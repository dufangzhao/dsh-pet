import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const launcher = fileURLToPath(new URL('../../apps/companion-service/local.mjs', import.meta.url));

function temporaryDirectory(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'dsh-pet-status-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function status(directory, port = 0) {
  return exec(process.execPath, [launcher, 'status'], {
    env: {
      ...process.env,
      COMPANION_DATA_DIR: directory,
      COMPANION_HOST: '127.0.0.1',
      COMPANION_PORT: String(port),
    },
    windowsHide: true,
    timeout: 10000,
  });
}

test('status before first start leaves the data directory absent', async (t) => {
  const directory = path.join(temporaryDirectory(t), 'new-agent');
  await assert.rejects(status(directory), { code: 1, stdout: /^Stopped /, stderr: '' });
  assert.equal(existsSync(directory), false);
});

test('status with a live pid and a missing token reports the missing file', async (t) => {
  const directory = temporaryDirectory(t);
  // The test process owns this live pid for the duration of the query.
  writeFileSync(path.join(directory, 'service.pid'), String(process.pid));
  await assert.rejects(status(directory), { code: 1, stdout: '', stderr: /operator-token/ });
  assert.equal(existsSync(path.join(directory, 'operator-token')), false);
});

test('status uses the stored token to report the live snapshot', async (t) => {
  const directory = temporaryDirectory(t);
  writeFileSync(path.join(directory, 'service.pid'), String(process.pid));
  writeFileSync(path.join(directory, 'operator-token'), 'fixture-token\n');
  const requests = [];
  const server = createServer((request, response) => {
    requests.push([request.method, request.url, request.headers.authorization]);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      value: { agent: { status: 'ready' }, plugins: [{ id: 'pet.cloud-exec', state: 'rejected' }] },
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server[Symbol.asyncDispose]());

  const { stdout } = await status(directory, server.address().port);
  assert.deepEqual(requests, [['GET', '/api/snapshot', 'Bearer fixture-token']]);
  assert.match(stdout, /^Running: /);
  assert.match(stdout, /Agent:\s+ready/);
  assert.match(stdout, /Unavailable on this host: pet\.cloud-exec/);
});
