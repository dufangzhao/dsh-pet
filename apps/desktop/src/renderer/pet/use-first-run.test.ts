/**
 * 远端首启的重启恢复回归。
 *
 * 重启后没有本次会话的 `started`，但持久化标记还在：表单与步骤都必须自己回来。
 * 这里用最小 React 替身驱动真实 hook，测到的是 hook 自己的判定。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DesktopCompanionState } from '@pet/contracts';

const harness = vi.hoisted(() => ({
  hooks: [] as {
    state?: unknown;
    ref?: { current: unknown };
    effectDeps?: readonly unknown[] | undefined;
    cleanup?: (() => void) | void;
  }[],
  cursor: 0,
  pending: [] as { slot: number; effect: () => (() => void) | void }[],
}));

function sameDeps(left: readonly unknown[] | undefined, right: readonly unknown[]): boolean {
  return (
    left !== undefined &&
    left.length === right.length &&
    left.every((item, index) => Object.is(item, right[index]))
  );
}

vi.mock('react', () => ({
  useState: <T>(initial: T) => {
    const slot = (harness.cursor += 1) - 1;
    const entry = (harness.hooks[slot] ??= {});
    if (!('state' in entry)) entry.state = initial;
    const setter = (next: T) => {
      entry.state =
        typeof next === 'function' ? (next as (previous: T) => T)(entry.state as T) : next;
    };
    return [entry.state as T, setter] as const;
  },
  useEffect: (effect: () => (() => void) | void, deps?: readonly unknown[]) => {
    const slot = (harness.cursor += 1) - 1;
    const entry = (harness.hooks[slot] ??= {});
    if (deps !== undefined && sameDeps(entry.effectDeps, deps)) return;
    entry.effectDeps = deps === undefined ? undefined : [...deps];
    harness.pending.push({ slot, effect });
  },
  useRef: <T>(initial: T) => {
    const slot = (harness.cursor += 1) - 1;
    const entry = (harness.hooks[slot] ??= {});
    entry.ref ??= { current: initial };
    return entry.ref as { current: T };
  },
}));

import type { CompanionView } from '../shared/use-companion.js';
import type { DeploymentChoiceView } from '../shared/use-deployment-choice.js';
import { useFirstRun, type FirstRunState } from './use-first-run.js';

let state: FirstRunState;

function render(companion: CompanionView, deployment: DeploymentChoiceView): void {
  harness.cursor = 0;
  state = useFirstRun({ companion, deployment, visible: true, onContinue: () => {} });
  for (const { slot, effect } of harness.pending.splice(0)) {
    const entry = (harness.hooks[slot] ??= {});
    entry.cleanup?.();
    entry.cleanup = effect();
  }
}

function rerender(companion: CompanionView, deployment: DeploymentChoiceView): void {
  render(companion, deployment);
  render(companion, deployment);
}

function unmount(): void {
  for (const entry of harness.hooks) {
    entry.cleanup?.();
    entry.cleanup = undefined;
  }
}

const remoteLive = (over: Partial<DesktopCompanionState> = {}): DesktopCompanionState =>
  ({
    version: 1,
    revision: 1,
    source: 'ready',
    mode: 'remote',
    localAgent: { phase: 'stopped', error: null },
    baseUrl: 'https://agent.example.test',
    configRevision: 2,
    connectionId: 'remote-2',
    phase: 'live',
    confirmedAt: 1,
    pending: [],
    error: null,
    snapshot: null,
    ...over,
  }) as DesktopCompanionState;

const companion = (over: Partial<DesktopCompanionState> = {}): CompanionView =>
  ({
    available: true,
    state: remoteLive(over),
    loading: false,
    readError: null,
    notice: null,
    refresh: () => {},
    connect: async () => ({
      outcome: 'refused',
      endpoint: null,
      configRevision: null,
      error: null,
    }),
    start: async () => ({ ok: true, value: null }),
    reconnect: async () => ({ ok: true, value: null }),
    disconnect: async () => ({ ok: true, value: null }),
    send: async () => ({ ok: true, value: null }),
    stopTask: async () => ({ ok: true, value: null }),
    stopForeground: async () => ({ ok: true, value: null }),
    openWeb: async () => ({ ok: true, value: null }),
    readProfile: async () => ({ ok: true, value: null }),
    readMemory: async () => ({ ok: true, value: null }),
    saveProfile: async () => ({ ok: true, value: null }),
    upsertFact: async () => ({ ok: true, value: null }),
    forgetFact: async () => ({ ok: true, value: null }),
    readTask: async () => ({ ok: true, value: null }),
    saveArtifact: async () => ({ ok: true, value: null }),
    saveMaterial: async () => ({ ok: true, value: null }),
    readMagpieCatalog: async () => ({ ok: true, value: null }),
    saveModel: async () => ({ ok: true, value: null }),
    testModel: async () => ({ ok: true, value: null }),
    completeAgentSetup: async () => ({ ok: true, value: { mode: 'remote', timestamp: 1 } }),
    completeLocalVoiceSetup: async () => ({ ok: true, value: { mode: 'local', timestamp: 1 } }),
    readVoice: async () => ({ ok: true, value: null }),
    saveVoiceSettings: async () => ({ ok: true, value: null }),
    saveAsrProvider: async () => ({ ok: true, value: null }),
    readAsrCatalog: async () => ({ ok: true, value: null }),
    readSpeech: async () => ({ ok: true, value: null }),
    saveTtsProvider: async () => ({ ok: true, value: null }),
    readTtsCatalog: async () => ({ ok: true, value: null }),
    setVoiceEnabled: async () => ({ ok: true, value: null }),
    setSpeechEnabled: async () => ({ ok: true, value: null }),
    testAsrConnection: async () => ({ ok: true, value: null }),
    testTtsConnection: async () => ({ ok: true, value: null }),
    onVoiceChanged: () => () => {},
    onSpeechChanged: () => () => {},
    clearNotice: () => {},
  }) as unknown as CompanionView;

const deployment = (over: Partial<DeploymentChoiceView> = {}): DeploymentChoiceView => ({
  available: true,
  loading: false,
  mode: 'remote',
  pendingLocalModel: false,
  pendingLocalWorkspace: false,
  pendingLocalVoice: false,
  pendingRemoteModel: false,
  pendingRemoteWorkspace: false,
  saving: null,
  error: null,
  completing: false,
  completionError: null,
  choose: async () => true,
  completeLocalWorkspaceSetup: async () => true,
  ...over,
});

beforeEach(() => {
  harness.hooks.length = 0;
  harness.cursor = 0;
  harness.pending.length = 0;
});

afterEach(() => unmount());

describe('远端首启重启恢复', () => {
  it('选完远端但还没填地址就退出重启：地址/令牌表单立刻回来', () => {
    // 重启后 started 是 false，只有持久化的 pendingRemoteModel 还在。
    rerender(
      companion({ phase: 'offline', connectionId: null }),
      deployment({ pendingRemoteModel: true }),
    );
    expect(state.prompt).not.toBeNull();
    expect(state.prompt?.stage).toBe('deploy');
    expect(state.prompt?.form).toMatchObject({ baseUrl: 'https://agent.example.test' });
    expect(state.prompt?.form?.busy).toBe(false);
  });

  it('远端已连上、模型步还欠着：重启直接回到 Step 2', () => {
    render(companion(), deployment({ pendingRemoteModel: true }));
    expect(state.prompt?.stage).toBe('model');
    expect(state.prompt?.model).toMatchObject({ mode: 'remote' });
    expect(state.prompt?.form).toBeNull();
  });

  it('远端模型已收口、工作区确认还欠着：重启直接回到 Step 3', () => {
    render(companion(), deployment({ pendingRemoteWorkspace: true }));
    expect(state.prompt?.stage).toBe('workspace');
    expect(state.prompt?.workspace).toMatchObject({ mode: 'remote' });
  });

  it('已完成远端档案不再弹引导', () => {
    render(companion(), deployment());
    expect(state.prompt).toBeNull();
    expect(state.resumable).toBe(false);
  });

  it('收起后可从菜单恢复当前步骤，而不是从头再问一次', () => {
    render(companion(), deployment({ pendingRemoteWorkspace: true }));
    expect(state.prompt?.stage).toBe('workspace');
    state.prompt?.dismiss();
    rerender(companion(), deployment({ pendingRemoteWorkspace: true }));
    expect(state.prompt).toBeNull();
    expect(state.resumable).toBe(true);
    state.reopen();
    rerender(companion(), deployment({ pendingRemoteWorkspace: true }));
    expect(state.prompt?.stage).toBe('workspace');
    expect(state.resumable).toBe(false);
  });

  it('本地走到工作区后改连远端，重新显示远端部署步骤', async () => {
    const choose = vi.fn(async () => true);
    const local = companion({
      mode: 'local-host',
      localAgent: { phase: 'running', error: null },
      connectionId: 'local-1',
    });
    const localChoice = deployment({ mode: 'local', pendingLocalWorkspace: true, choose });
    rerender(
      companion({ mode: null, phase: 'idle', connectionId: null }),
      deployment({ mode: 'unset', choose }),
    );
    state.prompt!.choices.find(({ key }) => key === 'local')!.onActivate();
    await Promise.resolve();
    rerender(local, localChoice);
    state.prompt!.choices.find(({ key }) => key === 'continue')!.onActivate();
    rerender(local, localChoice);
    expect(state.prompt?.workspace).toMatchObject({ mode: 'local' });

    // 本地断开后，部署卡允许在当前引导里切换方式。
    rerender({ ...local, state: { ...local.state!, phase: 'offline' } }, localChoice);
    state.prompt!.choices.find(({ key }) => key === 'remote')!.onActivate();
    await Promise.resolve();
    rerender(companion(), deployment({ pendingRemoteModel: true, choose }));

    expect(choose.mock.calls).toEqual([['local'], ['remote']]);
    expect(state.prompt?.stage).toBe('deploy');
    expect(state.prompt?.form).toMatchObject({ baseUrl: 'https://agent.example.test' });
  });

  it('部署方式还没答时仍停在 Step 1，且不可收起', () => {
    render(
      companion({ mode: null, phase: 'idle', connectionId: null }),
      deployment({ mode: 'unset' }),
    );
    expect(state.prompt?.stage).toBe('deploy');
    expect(state.prompt?.dismissible).toBe(false);
    expect(state.resumable).toBe(false);
  });
});
