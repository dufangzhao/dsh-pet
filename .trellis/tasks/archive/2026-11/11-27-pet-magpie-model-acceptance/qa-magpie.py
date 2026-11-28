"""Run an isolated Windows Magpie against the QA model upstream."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener


REPO = Path(__file__).resolve().parents[3]
UPSTREAM = Path(__file__).with_name('mock-upstream.mjs').resolve()
PLUGIN = REPO / 'integrations' / 'magpie-pet-agent'
CLIENT_ID = 'magpie-dsh-pet'
MODEL_IDS = ['group/pet-model', 'pet-qa/mock-alpha', 'pet-qa/mock-beta']
REPLY = 'magpie-pet-upstream-ok'
OPENER = build_opener(ProxyHandler({}))


def check(condition, description):
    if not condition:
        raise RuntimeError(description)


def available_ports():
    with socket.socket() as gateway, socket.socket() as upstream, socket.socket() as web:
        sockets = (gateway, upstream, web)
        for reserved in sockets:
            reserved.bind(('127.0.0.1', 0))
        return tuple(reserved.getsockname()[1] for reserved in sockets)


def listening(port):
    try:
        with socket.create_connection(('127.0.0.1', port), timeout=0.4):
            return True
    except OSError:
        return False


def environment(root, gateway, upstream):
    inherited = ('COMSPEC', 'PATH', 'PATHEXT', 'SYSTEMDRIVE', 'SYSTEMROOT', 'WINDIR')
    env = {name: os.environ[name] for name in inherited if name in os.environ}
    folders = {
        'USERPROFILE': root / 'profile',
        'APPDATA': root / 'profile' / 'AppData' / 'Roaming',
        'LOCALAPPDATA': root / 'profile' / 'AppData' / 'Local',
        'XDG_CONFIG_HOME': root / 'config',
        'XDG_CACHE_HOME': root / 'cache',
        'TEMP': root / 'temp',
        'TMP': root / 'temp',
    }
    for name, folder in folders.items():
        folder.mkdir(parents=True, exist_ok=True)
        env[name] = str(folder)
    return env | {
        'MAGPIE_ADDR': f'127.0.0.1:{gateway}',
        'MAGPIE_NO_ACCOUNTS': '1',
        'MOCK_PORT': str(upstream),
        'MOCK_LOG': str(root / 'requests.jsonl'),
        'MOCK_STATE': str(root / 'mock-state.json'),
    }


def cli(executable, root, env, *args):
    result = subprocess.run(
        [str(executable), *args], cwd=root, env=env, capture_output=True,
        encoding='utf-8', errors='replace', timeout=20,
    )
    if result.returncode:
        detail = (result.stderr or result.stdout).strip().splitlines()
        message = detail[0][:250] if detail else 'no output'
        raise RuntimeError(f'Magpie {args[0]} failed ({result.returncode}): {message}')
    return result.stdout.strip()


@contextmanager
def running(command, root, env, *, output=subprocess.DEVNULL):
    with subprocess.Popen(
        command, cwd=root, env=env, stdin=subprocess.DEVNULL,
        stdout=output, stderr=subprocess.STDOUT,
    ) as process:
        try:
            yield process
        finally:
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=10)


def call(url, body=None, *, gateway=False):
    headers = {'Authorization': f'Bearer {CLIENT_ID}'} if gateway else {}
    if body is not None:
        headers['Content-Type'] = 'application/json'
        body = json.dumps(body).encode()
    request = Request(url, data=body, headers=headers)
    try:
        with OPENER.open(request, timeout=7) as response:
            return response.status, response.read().decode()
    except HTTPError as error:
        with error:
            return error.code, error.read().decode()


def wait_ready(url, process, *, accepted_status=(200,)):
    deadline = time.monotonic() + 15
    status = None
    while time.monotonic() < deadline:
        check(process.poll() is None, f'Fixture process exited ({process.returncode})')
        try:
            status, _ = call(url)
            if status in accepted_status:
                return status
        except (OSError, URLError):
            pass
        time.sleep(0.15)
    raise RuntimeError(f'Fixture did not become ready at {url} (last HTTP status: {status})')


def inference_calls(root):
    log = root / 'requests.jsonl'
    if not log.exists():
        return []
    completions = []
    for line in log.read_text(encoding='utf-8').splitlines():
        row = json.loads(line)
        if row['method'] == 'POST' and row['path'].endswith('/chat/completions'):
            completions.append({key: row[key] for key in ('path', 'model', 'stream')})
    return completions


def verify(root, gateway_url, upstream_url):
    baseline = len(inference_calls(root))
    status, body = call(f'{gateway_url}/models', gateway=True)
    ids = sorted(model['id'] for model in json.loads(body)['data'])
    check(status == 200 and ids == MODEL_IDS, f'Unexpected fixture catalog: {status}, {ids}')
    check(len(inference_calls(root)) == baseline, 'Catalog read called the model upstream')

    payload = {'model': 'pet-qa/mock-alpha', 'input': 'QA fixture', 'stream': True}
    check(call(f'{upstream_url}/control', {'fail': True, 'failStatus': 400})[0] == 200,
          'Could not enable the fixture failure')
    failure, _ = call(f'{gateway_url}/responses', payload, gateway=True)
    check(failure == 400, f'Expected a failing inference, got HTTP {failure}')
    check(call(f'{upstream_url}/control', {'fail': False})[0] == 200,
          'Could not release the fixture failure')
    for model in (payload['model'], 'group/pet-model'):
        status, body = call(f'{gateway_url}/responses', payload | {'model': model}, gateway=True)
        events = [json.loads(line[6:]) for line in body.splitlines()
                  if line.startswith('data: {')]
        delta = ''.join(event['delta'] for event in events
                        if event.get('type') == 'response.output_text.delta')
        check(status == 200 and delta == REPLY and
              any(event.get('type') == 'response.completed' for event in events),
              f'{model} did not return the expected completed Responses stream (HTTP {status})')
    calls = inference_calls(root)[baseline:]
    check([request['model'] for request in calls] == ['mock-alpha', 'mock-alpha', 'mock-beta']
          and all(request['stream'] is True for request in calls),
          f'Unexpected upstream inference sequence: {calls}')
    return {'modelIds': ids, 'catalogInferenceCalls': 0, 'failedResponseStatus': failure,
            'successfulResponseStreams': 2, 'upstreamInferenceCalls': calls}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--magpie-cli', type=Path, default=(
        Path(os.environ['LOCALAPPDATA']) / 'Programs' / 'magpie' / 'magpie.com'))
    parser.add_argument('--hold-seconds', type=int, default=0,
                        help='Start the local Magpie UI and keep the fixture up for a native test')
    args = parser.parse_args()
    if args.hold_seconds < 0:
        parser.error('--hold-seconds must be nonnegative')
    executable = args.magpie_cli.resolve(strict=True)
    gateway_exe = executable.with_suffix('.exe').resolve(strict=True)
    node = shutil.which('node.exe')
    check(node and UPSTREAM.is_file(), 'Install native Node and locate the QA mock upstream')

    cache = REPO / '.cache'
    cache.mkdir(exist_ok=True)
    daily_before = listening(3425)
    gateway, upstream, web = available_ports()
    gateway_url = f'http://127.0.0.1:{gateway}/v1'
    upstream_url = f'http://127.0.0.1:{upstream}'
    web_url = f'http://127.0.0.1:{web}'
    with tempfile.TemporaryDirectory(prefix='qa-magpie-isolated-', dir=cache) as directory:
        root = Path(directory).resolve()
        env = environment(root, gateway, upstream)
        version = cli(executable, root, env, '--version')
        node_version = subprocess.check_output([node, '--version'], cwd=root, env=env,
                                               text=True, timeout=5).strip()
        data = cli(executable, root, env, 'data')
        data_paths = dict(line.split(': ', 1) for line in data.splitlines() if ': ' in line)
        check(Path(data_paths.get('files', '')).resolve() == root / 'config' / 'magpie'
              and Path(data_paths.get('cache', '')).resolve() == root / 'cache' / 'magpie',
              'Magpie configuration and cache did not both resolve inside the fixture')
        with running([node, str(UPSTREAM)], root, env) as mock, (root / 'magpie.log').open('wb') as log:
            wait_ready(f'{upstream_url}/stats', mock)
            cli(executable, root, env, 'provider', 'add', 'pet-qa', f'url={upstream_url}/v1',
                'key=fixture-only', 'list=off', 'models=mock-alpha,mock-beta')
            cli(executable, root, env, 'provider', 'set', 'pet-qa', 'errors=pass')
            cli(executable, root, env, 'group', 'add', 'pet-model',
                'models=pet-qa/mock-beta', 'routing=order')
            cli(executable, root, env, 'plugin', 'add', str(PLUGIN))
            agents = cli(executable, root, env, 'agents')
            check('dsh-pet' in agents or 'Pet Agent' in agents, 'Pet Agent was not registered')
            cli(executable, root, env, 'visible', 'dsh-pet', 'pet-qa,pet-model')
            if args.hold_seconds:
                command = [str(gateway_exe), 'web', '--addr', f'127.0.0.1:{web}', '--no-open']
            else:
                command = [str(gateway_exe), 'serve']
            with running(command, root, env, output=log) as magpie:
                wait_ready(gateway_url.removesuffix('/v1'), magpie)
                cli(executable, root, env, 'healthcheck', '--addr', env['MAGPIE_ADDR'])
                observed = json.loads(cli(executable, root, env, 'status', '--json',
                                          '--addr', env['MAGPIE_ADDR']))
                check(observed['pid'] == magpie.pid and observed['addr'] == env['MAGPIE_ADDR']
                      and Path(observed['file']).resolve().parent == root / 'config' / 'magpie',
                      'Gateway status did not match the fixture process and profile')
                result = verify(root, gateway_url, upstream_url)
                print(json.dumps({'magpie': version, 'node': node_version,
                                  'gatewayPid': magpie.pid, 'mockPid': mock.pid,
                                  'gatewayUrl': gateway_url, 'upstreamUrl': upstream_url,
                                  'isolatedRoot': str(root), 'magpieDataPathsVerified': True,
                                  'petAgentRegistered': True,
                                  'dailyGatewayListeningBefore': daily_before} | result, indent=2),
                      flush=True)
                if args.hold_seconds:
                    web_status = wait_ready(web_url, magpie, accepted_status=(200, 401, 403))
                    web_entry = re.search(r'https?://' + re.escape(f'127.0.0.1:{web}')
                                          + r'[^\s\x1b]*[?#][^\s\x1b]+',
                                          (root / 'magpie.log').read_text(encoding='utf-8'))
                    check(web_entry is not None, 'Magpie did not write the local browser entry')
                    handoff = Path(env['USERPROFILE']) / '.config' / 'dsh-pet' / 'magpie-agent.json'
                    print(json.dumps({'magpieWeb': web_url, 'webStatus': web_status,
                                      'localWebLog': str(root / 'magpie.log'),
                                      'webEntryWritten': True,
                                      'PET_MAGPIE_HANDOFF_PATH': str(handoff),
                                      'handoffExistsBeforeConnect': handoff.exists(),
                                      'requestLog': env['MOCK_LOG'],
                                      'holdSeconds': args.hold_seconds}, indent=2), flush=True)
                    time.sleep(args.hold_seconds)
    check(not any(listening(port) for port in (gateway, upstream, web)), 'Fixture ports are still listening')
    check(not root.exists(), 'Fixture directory still exists')
    print(json.dumps({'dailyGatewayListeningAfter': listening(3425),
                      'fixtureProcessesAndDataRemoved': True}))


if __name__ == '__main__':
    try:
        main()
    except RuntimeError as error:
        raise SystemExit(str(error)) from None
