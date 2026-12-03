import { makeError, type DesktopCompanionState } from '@pet/contracts';
import { COMPANION_MANUAL_CONNECTOR_ID, type CompanionModelView } from '@pet/contracts';
import { describe, expect, it } from 'vitest';

import { initialDesktopCompanionState } from '../console/test-state.js';
import { PET_COPY } from './copy.js';
import {
  basenameOf,
  firstRunDismissible,
  firstRunPending,
  firstRunStage,
  firstRunStepLabel,
  firstRunView,
  modelWaitView,
  type FirstRunInput,
  type RemoteReceipt,
} from './first-run.js';

const state = (over: Partial<DesktopCompanionState> = {}): DesktopCompanionState => ({
  ...initialDesktopCompanionState(),
  source: 'ready',
  ...over,
});

const input = (over: Partial<FirstRunInput> = {}): FirstRunInput => ({
  step: 'ask',
  state: state(),
  saving: null,
  submitting: false,
  saveError: null,
  connectError: null,
  remoteReceipt: null,
  addressConflict: false,
  ...over,
});

const running = { phase: 'running', error: null } as const;
const receipt: RemoteReceipt = {
  baseUrl: 'https://agent.example.test',
  configRevision: 2,
  connectionId: 'remote-2',
};

function remoteState(over: Partial<DesktopCompanionState> = {}): DesktopCompanionState {
  return state({ ...receipt, mode: 'remote', phase: 'live', ...over });
}

describe('firstRunView', () => {
  it('offers both choices and keeps them disabled while Main saves the answer', () => {
    const view = firstRunView(input());
    expect(view.text).toBe(PET_COPY.deploymentQuestion);
    expect(view.choices.map((choice) => choice.label)).toEqual([
      PET_COPY.deploymentLocal,
      PET_COPY.deploymentRemote,
    ]);
    expect(view.form).toBeUndefined();

    const saving = firstRunView(input({ saving: 'remote' }));
    expect(saving.text).toBe(PET_COPY.firstRunSaving);
    expect(saving.choices).toMatchObject([
      { action: 'local', disabled: true },
      { action: 'remote', disabled: true, busy: true },
    ]);
    expect(saving.form).toBeUndefined();
  });

  it('shows local progress until the owned connection is live', () => {
    const starting = firstRunView(input({ step: 'local', state: remoteState() }));
    expect(starting.text).toBe(PET_COPY.firstRunLocalStarting);
    expect(starting.choices).toHaveLength(0);

    const connecting = firstRunView(
      input({ step: 'local', state: remoteState({ localAgent: running }) }),
    );
    expect(connecting.text).toBe(PET_COPY.firstRunLocalConnecting);
    expect(connecting.choices).toHaveLength(0);

    const live = firstRunView(
      input({ step: 'local', state: remoteState({ mode: 'local-host', localAgent: running }) }),
    );
    expect(live.text).toBe(PET_COPY.firstRunLocalLive);
    expect(live.choices.map((choice) => choice.action)).toEqual(['continue']);
  });

  it('keeps the voice step on the local service instead of a bare Continue', () => {
    const starting = firstRunView(input({ step: 'voice', state: remoteState() }));
    expect(starting.text).toBe(PET_COPY.firstRunLocalStarting);
    expect(starting.choices).toHaveLength(0);

    const failed = firstRunView(
      input({
        step: 'voice',
        state: remoteState({
          phase: 'offline',
          localAgent: { phase: 'failed', failureStage: 'start', error: makeError('unavailable') },
        }),
      }),
    );
    expect(failed.text).toBe(PET_COPY.firstRunLocalFailedStart);
    expect(failed.choices.map((choice) => choice.action)).toEqual(['local', 'remote']);
  });

  it.each([
    ['start', PET_COPY.firstRunLocalFailedStart],
    ['connect', PET_COPY.firstRunLocalFailedConnect],
  ] as const)(
    'shows a local %s failure even with the previous remote projection',
    (stage, text) => {
      const view = firstRunView(
        input({
          step: 'local',
          state: remoteState({
            phase: 'offline',
            localAgent: { phase: 'failed', failureStage: stage, error: makeError('unavailable') },
          }),
        }),
      );
      expect(view.text).toBe(text);
      expect(view.tone).toBe('error');
      expect(view.choices).toMatchObject([
        { action: 'local', label: PET_COPY.firstRunRetryLocal },
        { action: 'remote' },
      ]);
      expect(view.error).toBeTruthy();
    },
  );

  it('routes a still-running local service through the local choice to reconnect', () => {
    const view = firstRunView(
      input({
        step: 'local',
        state: remoteState({ mode: 'local-host', phase: 'offline', localAgent: running }),
      }),
    );
    expect(view.text).toBe(PET_COPY.firstRunLocalFailedConnect);
    expect(view.choices).toMatchObject([
      { action: 'local', label: PET_COPY.firstRunReconnect },
      { action: 'remote' },
    ]);
  });

  it('keeps the remote form ready for retry after the matching connection refuses its token', () => {
    const view = firstRunView(
      input({
        step: 'remote',
        remoteReceipt: receipt,
        state: remoteState({ phase: 'offline', error: makeError('auth-failed') }),
      }),
    );
    expect(view.text).toBe(PET_COPY.firstRunRemoteFailed);
    expect(view.form).toEqual({ busy: false, error: PET_COPY.firstRunAuthFailed });
    expect(view.choices.map((choice) => choice.action)).toEqual(['local']);
  });

  it.each([
    ['address', { baseUrl: 'https://other.example.test' }],
    ['revision', { configRevision: 3 }],
    ['connection ID', { connectionId: 'remote-3' }],
    ['mode', { mode: 'local-host' }],
  ] satisfies [string, Partial<DesktopCompanionState>][])(
    'keeps Continue hidden when the live %s differs from the receipt',
    (_, other) => {
      const view = firstRunView(
        input({ step: 'remote', remoteReceipt: receipt, state: remoteState(other) }),
      );
      expect(view.form).toBeDefined();
      expect(view.choices.map((choice) => choice.action)).not.toContain('continue');
    },
  );

  it('offers Continue only for a matching remote live projection after the request settles', () => {
    const current = { step: 'remote', state: remoteState() } as const;
    expect(firstRunView(input(current)).form).toBeDefined();
    const pending = firstRunView(input({ ...current, remoteReceipt: receipt, submitting: true }));
    expect(pending.form).toEqual({ busy: true, error: null });
    expect(pending.choices).toHaveLength(0);
    const live = firstRunView(input({ ...current, remoteReceipt: receipt }));
    expect(live.text).toBe(PET_COPY.firstRunRemoteLive);
    expect(live.form).toBeUndefined();
    expect(live.choices.map((choice) => choice.action)).toEqual(['continue']);
  });
});

describe('firstRunDismissible', () => {
  it('keeps the unanswered deployment question from being closed', () => {
    expect(firstRunDismissible('ask')).toBe(false);
    expect(firstRunDismissible('local')).toBe(true);
    expect(firstRunDismissible('remote')).toBe(true);
    expect(firstRunDismissible('voice')).toBe(true);
  });
});

describe('四步顺序与重启恢复', () => {
  const base = {
    mode: 'local',
    pendingLocalModel: false,
    pendingLocalWorkspace: false,
    pendingLocalVoice: false,
  };

  it('未答部署方式时永远停在 Step 1', () => {
    expect(firstRunStage({ ...base, mode: 'unset', pendingLocalModel: true })).toBe('deploy');
    expect(firstRunStage({ ...base, mode: null })).toBe('deploy');
  });

  it('持久化标记决定重启后的起点，且后一步优先', () => {
    expect(firstRunStage(base)).toBe('deploy');
    expect(firstRunStage({ ...base, pendingLocalModel: true })).toBe('model');
    expect(firstRunStage({ ...base, pendingLocalWorkspace: true })).toBe('workspace');
    expect(firstRunStage({ ...base, pendingLocalModel: true, pendingLocalWorkspace: true })).toBe(
      'workspace',
    );
    expect(firstRunStage({ ...base, pendingLocalModel: true, pendingLocalVoice: true })).toBe(
      'voice',
    );
  });

  it('远端重启后回到远端自己的那一步，本地标记不冒充远端进度', () => {
    const remote = { ...base, mode: 'remote' };
    expect(firstRunStage(remote)).toBe('deploy');
    expect(firstRunStage({ ...remote, pendingRemoteModel: true })).toBe('model');
    expect(firstRunStage({ ...remote, pendingRemoteWorkspace: true })).toBe('workspace');
    expect(
      firstRunStage({ ...remote, pendingRemoteModel: true, pendingRemoteWorkspace: true }),
    ).toBe('workspace');
    // 本地残留标记不能让远端跳到语音步：远端根本没有本机语音配置。
    expect(firstRunStage({ ...remote, pendingLocalModel: true, pendingLocalVoice: true })).toBe(
      'deploy',
    );
  });

  it('已完成远端档案没有任何待补标记，不会再弹引导', () => {
    const remote = { ...base, mode: 'remote' };
    expect(firstRunPending(remote)).toBe(false);
    expect(firstRunPending({ ...remote, pendingRemoteModel: true })).toBe(true);
    expect(firstRunPending({ ...remote, pendingRemoteWorkspace: true })).toBe(true);
    expect(firstRunPending({ ...base, mode: 'local', pendingLocalWorkspace: true })).toBe(true);
  });

  it('步骤标签是第 X/4 步 · 标题，远端模式同样保留四步', () => {
    expect(firstRunStepLabel('deploy')).toBe('第 1/4 步 · 运行方式');
    expect(firstRunStepLabel('model')).toBe('第 2/4 步 · 模型网关');
    expect(firstRunStepLabel('workspace')).toBe('第 3/4 步 · 工作区');
    expect(firstRunStepLabel('voice')).toBe('第 4/4 步 · 语音（可选）');
    expect(basenameOf('D:\\Projects\\my-notes')).toBe('my-notes');
    expect(basenameOf('/srv/agent/')).toBe('agent');
  });
});

describe('modelWaitView：保存、启用、应用、验证分开说', () => {
  const binding = {
    connectorId: COMPANION_MANUAL_CONNECTOR_ID,
    configRevision: 7,
    credentialVersion: 'v1',
  };
  const view = (over: Partial<CompanionModelView> = {}): CompanionModelView => ({
    profileRevision: 3,
    desired: { mode: 'model', connectorId: COMPANION_MANUAL_CONNECTOR_ID },
    applied: binding,
    enabled: true,
    connectors: [
      {
        id: COMPANION_MANUAL_CONNECTOR_ID,
        label: 'Manual',
        synthetic: false,
        configRevision: 7,
        settings: {
          baseUrl: 'https://api.example.test/v1',
          model: 'gpt-4o',
          authMode: 'gateway-key',
        },
        model: 'gpt-4o',
        credential: {
          required: true,
          available: true,
          source: 'memory',
          version: 'v1',
          writable: true,
        },
        capabilities: { supportsImages: true },
        manual: {
          providers: [
            {
              id: 'p1',
              label: 'OpenAI',
              baseUrl: 'https://api.example.test/v1',
              authMode: 'api-key',
              models: [
                {
                  id: 'gpt-4o',
                  label: 'gpt-4o',
                  contextWindow: 128_000,
                  maxOutputTokens: 8192,
                  supportsImages: true,
                },
              ],
            },
          ],
          activeProviderId: 'p1',
          activeModelId: 'gpt-4o',
        },
      },
    ],
    check: {
      state: 'verified',
      commandId: 'test-1',
      binding,
      startedAt: 1,
      checkedAt: 2,
      elapsedMs: 9,
      evidence: 'network',
      error: null,
    },
    error: null,
    ...over,
  });

  it('没有配置时如实说还没保存，不点亮下一步', () => {
    const empty = view({
      desired: { mode: 'model', connectorId: COMPANION_MANUAL_CONNECTOR_ID },
      applied: null,
      connectors: [
        {
          ...view().connectors[0]!,
          manual: { providers: [], activeProviderId: null, activeModelId: null },
        },
      ],
    });
    expect(modelWaitView(empty)).toEqual({
      tone: 'muted',
      text: PET_COPY.firstRunModelWaitEmpty,
      ready: false,
    });
    expect(modelWaitView(undefined).text).toBe('正在读取模型配置…');
  });

  it('已保存但未应用/未启用、测试中、失败、通过各有自己的话', () => {
    expect(modelWaitView(view({ applied: null })).text).toContain('请先在设置页启用该模型');
    expect(
      modelWaitView(view({ check: { ...view().check, state: 'validating', evidence: null } })).text,
    ).toContain('正在测试 gpt-4o 连通性');
    expect(
      modelWaitView(
        view({
          check: {
            ...view().check,
            state: 'failed',
            evidence: null,
            error: makeError('auth-failed'),
          },
        }),
      ).text,
    ).toContain('测试未通过');
    const ready = modelWaitView(view());
    expect(ready).toEqual({
      tone: 'ok',
      text: '已就绪：OpenAI / gpt-4o（连接测试通过）',
      ready: true,
    });
    // 网络证据缺失时不算通过。
    expect(modelWaitView(view({ check: { ...view().check, evidence: 'synthetic' } })).ready).toBe(
      false,
    );
  });
});
