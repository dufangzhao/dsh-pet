// QA 隔离测试 Agent：独立数据目录 + 临时令牌 + 固定回环端口，只服务本次验收。
// 走 apps/companion-service 的源码入口（与既有测试 Agent 相同：node --import tsx src/main.ts）。
import { readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const serviceDir = path.join(root, 'apps/companion-service');
const token = readFileSync(path.join(here, 'token'), 'utf8').trim();
const port = '4151';
const dataDir = path.join(here, 'data');
const stopFile = path.join(here, 'stop');

const child = spawn(
  process.execPath,
  ['--import', 'tsx', 'src/main.ts'],
  {
    cwd: serviceDir,
    env: {
      SystemRoot: process.env.SystemRoot,
      WINDIR: process.env.WINDIR,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      PATH: process.env.PATH,
      USERPROFILE: process.env.USERPROFILE,
      APPDATA: process.env.APPDATA,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      COMPANION_TOKEN: token,
      COMPANION_PORT: port,
      COMPANION_HOST: '127.0.0.1',
      COMPANION_MODE: 'scripted',
      COMPANION_DATA_DIR: dataDir,
      COMPANION_STOP_FILE: stopFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);
child.stdout.on('data', (b) => process.stdout.write(b));
child.stderr.on('data', (b) => process.stderr.write(b));
child.on('exit', (code) => {
  writeFileSync(path.join(here, 'agent-exit.json'), JSON.stringify({ at: new Date().toISOString(), code }));
  process.exit(code ?? 0);
});
writeFileSync(path.join(here, 'agent-pid'), String(child.pid));
console.log('spawned', child.pid, 'port', port);
