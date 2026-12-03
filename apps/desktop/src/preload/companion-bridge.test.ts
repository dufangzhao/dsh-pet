import { expect, it, vi } from 'vitest';
import { DESKTOP_COMPANION_AGENT_IPC, DESKTOP_COMPANION_IPC } from '@pet/contracts';
import { createDesktopCompanionBridge } from './companion-bridge.js';

it('exposes only the frozen companion contract and checks the arity of each Agent method', async () => {
  const ok = { ok: true, value: null };
  const invoke = vi.fn(async () => ok);
  const bridge = createDesktopCompanionBridge(
    invoke,
    () => () => {},
    () => () => {},
  );
  expect(Object.isFrozen(bridge)).toBe(true);
  expect(Object.keys(bridge).sort()).toEqual(
    [
      ...Object.keys(DESKTOP_COMPANION_IPC).filter(
        (key) => key !== 'changed' && key !== 'deploymentChoiceChanged',
      ),
      ...Object.keys(DESKTOP_COMPANION_AGENT_IPC),
      'version',
      'onChanged',
      'onDeploymentChoiceChanged',
    ].sort(),
  );
  const oneArgument = {
    ...DESKTOP_COMPANION_AGENT_IPC,
    completeLocalWorkspaceSetup: DESKTOP_COMPANION_IPC.completeLocalWorkspaceSetup,
    recordPetInteraction: DESKTOP_COMPANION_IPC.recordPetInteraction,
  };
  const input = { connectionId: 'current' };
  for (const name of Object.keys(oneArgument) as (keyof typeof oneArgument)[]) {
    const method = bridge[name] as (...args: unknown[]) => Promise<unknown>;
    invoke.mockClear();
    for (const args of [[], [input, 'extra']])
      expect(await method(...args)).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
    expect(invoke).not.toHaveBeenCalled();
    expect(await method(input)).toEqual(ok);
    expect(invoke).toHaveBeenCalledExactlyOnceWith(oneArgument[name], input);
  }
  invoke.mockClear();
  const workspace = { ...input, expectedWorkspaceRoot: '/workspace' };
  expect(await bridge.completeLocalWorkspaceSetup?.(workspace)).toEqual(ok);
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    DESKTOP_COMPANION_IPC.completeLocalWorkspaceSetup,
    workspace,
  );
});
