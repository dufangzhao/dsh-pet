import type { ChildProcess } from 'node:child_process';
import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import type { DesktopLocalAgentState } from '@pet/contracts';
import type { DesktopCompanionController } from './companion-client-controller.js';
import { LocalAgentLifecycle } from './local-agent-lifecycle.js';
import { startLocalAgent } from './local-agent-process.js';

vi.mock('node:child_process', () => ({ fork: vi.fn() }));
vi.mock('@pet/local-host', () => ({
  openPrivateDirectory: async (path: string) => ({ path }),
}));

afterEach(() => vi.useRealTimers());

it('bounds shutdown and refuses a second writer when terminating the first child fails', async () => {
  vi.useFakeTimers();
  const child = Object.assign(new EventEmitter(), {
    connected: true,
    pid: 1,
    send: vi.fn().mockReturnValue(true),
    kill: vi.fn().mockReturnValue(false),
    disconnect: vi.fn(() => {
      child.connected = false;
    }),
  });
  vi.mocked(fork).mockReturnValue(child as unknown as ChildProcess);
  const companion = {
    setLocalAgent: vi.fn<(state: DesktopLocalAgentState) => void>(),
    selectDeployment: vi.fn().mockResolvedValue(undefined),
    connectOwnedAgent: vi.fn().mockResolvedValue({ ok: true, value: { phase: 'live' } }),
    retireOwnedAgent: vi.fn().mockResolvedValue(undefined),
  };
  const lifecycle = new LocalAgentLifecycle(
    companion as unknown as DesktopCompanionController,
    (signal) =>
      startLocalAgent(
        { executable: 'electron', entry: 'agent', projectRoot: 'root', dataDirectory: 'profile' },
        signal,
      ),
  );
  lifecycle.select('local');
  await vi.advanceTimersByTimeAsync(0);
  child.emit('message', { port: 49152 });
  await vi.advanceTimersByTimeAsync(0);
  expect(companion.connectOwnedAgent).toHaveBeenCalledOnce();

  lifecycle.select('remote');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(child.disconnect).toHaveBeenCalledOnce();
  expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  expect(companion.setLocalAgent).toHaveBeenLastCalledWith({
    phase: 'failed',
    error: expect.objectContaining({ code: 'timeout' }),
  });

  lifecycle.select('local');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(fork).toHaveBeenCalledOnce();
  const closed = expect(lifecycle.close()).rejects.toMatchObject({ error: { code: 'timeout' } });
  await vi.advanceTimersByTimeAsync(20_000);
  await closed;
  expect(fork).toHaveBeenCalledOnce();
  child.emit('exit', null, 'SIGKILL');
});
