import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = await fs.realpath(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'));
const cache = path.join(root, '.cache');
const out = path.join(cache, 'm1-host-bridge');
const entry = path.join(out, 'main.cjs');
const report = path.join(out, 'report.json');
await build({
  entryPoints: [path.join(root, 'qa/probes/host-bridge-smoke.ts')],
  outfile: entry,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
});
await fs.rm(report, { force: true });

const require = createRequire(import.meta.url);
const electron = require('electron');
const env = {};
for (const key of [
  'SystemRoot',
  'WINDIR',
  'TEMP',
  'TMP',
  'PATH',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
])
  if (process.env[key]) env[key] = process.env[key];

const profileId = `host-bridge-${randomUUID()}`;
const profile = path.join(cache, `pet-demo-acceptance-${profileId}`);
await fs.mkdir(profile);
try {
  const child = spawn(electron, [entry, `--demo-acceptance=${profileId}`], {
    cwd: root,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  const timeout = setTimeout(() => child.kill(), 30_000);
  try {
    const [code] = await once(child, 'exit');
    if (code !== 0) throw new Error(`Host bridge Electron exited with code ${code}`);
    const result = JSON.parse(await fs.readFile(report, 'utf8'));
    if (result.status !== 'passed') throw new Error('Host bridge assertions failed');
  } finally {
    clearTimeout(timeout);
  }
} finally {
  if ((await fs.realpath(profile)) !== profile)
    throw new Error('Host bridge profile changed its physical path');
  await fs.rm(profile, { recursive: true });
}
