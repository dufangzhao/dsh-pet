import { readFileSync } from 'node:fs';
import type { PluginContext } from '@pet/plugin-sdk';
import { expect, it, vi } from 'vitest';
import plugin from './index.js';

const signal = new AbortController().signal;
const task = { taskId: 'test', signal };

function unexpectedHostCall(): never {
  throw new Error('The QQ invitation only uses the supplied status');
}

async function registerContributions() {
  const contribute = vi.fn<PluginContext['contribute']>();
  await plugin.activate({
    owner: { pluginId: 'pet.page-qq', instanceId: 'default', generation: 1 },
    signal,
    config: {},
    provide: unexpectedHostCall,
    contribute,
    effect: unexpectedHostCall,
    host: {
      version: 1,
      config: { get: unexpectedHostCall, save: unexpectedHostCall },
      capabilities: { invoke: unexpectedHostCall },
      media: { openInput: unexpectedHostCall, openOutput: unexpectedHostCall },
    },
  });
  return contribute.mock.calls;
}

async function invitationCommand() {
  const calls = await registerContributions();
  const handler = calls.find(([id]) => id === 'invite')?.[1];
  if (!handler) throw new Error('Missing QQ invitation command');
  return handler;
}

it('registers the settings section and its declared invitation command', async () => {
  const manifest: unknown = JSON.parse(
    readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'),
  );
  expect(manifest).toMatchObject({
    contributes: [
      { id: 'setup', kind: 'settings', bubble: true, invitationCommand: 'invite' },
      { id: 'invite', kind: 'command', handler: 'invite' },
    ],
  });
  expect(await registerContributions()).toEqual([['setup'], ['invite', expect.any(Function)]]);
});

it('offers to finish an installed, partially configured setup', async () => {
  const invite = await invitationCommand();
  const input = Object.freeze({ installed: true, deferred: false, accountConfigured: false });
  expect(await invite(task, input)).toEqual({
    text: '要在 QQ 上继续聊天吗？',
    actionLabel: '打开 QQ 接入设置',
  });
});

it.each([
  ['installation is missing', { installed: false, deferred: false, accountConfigured: false }],
  ['setup was deferred', { installed: true, deferred: true, accountConfigured: false }],
  ['the account is configured', { installed: true, deferred: false, accountConfigured: true }],
  ['account status is unknown', { installed: true, deferred: false, accountConfigured: null }],
] as const)('returns no invitation when %s', async (_name, input) => {
  const invite = await invitationCommand();
  expect(await invite(task, input)).toBeNull();
});

it('requires the supplied installation, deferral and account facts', async () => {
  const invite = await invitationCommand();
  expect(await invite(task, null)).toBeNull();
  expect(await invite(task, { installed: true, accountConfigured: false })).toBeNull();
});
