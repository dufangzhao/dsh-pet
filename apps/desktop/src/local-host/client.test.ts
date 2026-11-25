import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { localHostEnvironment, resolveLocalHostExecutable } from './client.js';
const pnpmElectron = fileURLToPath(
  new URL('../../../../node_modules/electron/dist/electron.exe', import.meta.url),
);
afterEach(() => vi.unstubAllEnvs());
it('keeps a direct executable path canonical', async () => {
  const executablePath = await realpath(process.execPath);
  expect(await resolveLocalHostExecutable(executablePath)).toBe(executablePath);
});
it.skipIf(process.platform !== 'win32')(
  'resolves the pnpm Electron launcher alias to the path accepted by strict startup checks',
  async () => {
    const executablePath = await resolveLocalHostExecutable(pnpmElectron);
    expect(executablePath).toBe(await realpath(pnpmElectron));
    expect(await resolveLocalHostExecutable(executablePath)).toBe(executablePath);
    expect(path.win32.normalize(executablePath)).not.toBe(path.win32.normalize(pnpmElectron));
  },
);
it('preserves only explicit OS-native paths display locale and per-user directories', () => {
  const source = {
    SystemRoot: 'C:\\Windows',
    SystemDrive: 'C:',
    PATH: '/fixed/os/bin',
    HOME: '/private/home',
    USERPROFILE: 'C:\\Users\\fixture',
    APPDATA: 'C:\\Users\\fixture\\AppData',
    DISPLAY: ':25',
    XAUTHORITY: '/private/auth',
    XDG_RUNTIME_DIR: '/private/runtime',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/private/bus',
    LANG: 'en_US.UTF-8',
    TZ: 'UTC',
  };
  const result = localHostEnvironment(source);
  expect(result).toEqual(source);
  expect(result).not.toBe(source);
});
it('never implicitly forwards Agent model DSH keys or Electron/Node loader modes from the actual GUI environment', () => {
  for (const name of [
    'AGENT_TOKEN',
    'MODEL_API_KEY',
    'DSH_API_KEY',
    'G0_UNDECLARED_KEY',
    'RANDOM_TOKEN',
    'NODE_OPTIONS',
    'ELECTRON_RUN_AS_NODE',
    'LD_PRELOAD',
    'LD_LIBRARY_PATH',
  ])
    vi.stubEnv(name, 'synthetic-not-a-real-secret');
  vi.stubEnv('HOME', '/controlled/gui/home');
  vi.stubEnv('DISPLAY', ':25');
  const environment = localHostEnvironment();
  expect(environment['HOME']).toBe('/controlled/gui/home');
  expect(environment['DISPLAY']).toBe(':25');
  for (const name of [
    'AGENT_TOKEN',
    'MODEL_API_KEY',
    'DSH_API_KEY',
    'G0_UNDECLARED_KEY',
    'RANDOM_TOKEN',
    'NODE_OPTIONS',
    'ELECTRON_RUN_AS_NODE',
    'LD_PRELOAD',
    'LD_LIBRARY_PATH',
  ])
    expect(Object.hasOwn(environment, name)).toBe(false);
});
