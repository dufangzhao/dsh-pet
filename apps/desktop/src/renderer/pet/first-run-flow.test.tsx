import {
  COMPANION_MANUAL_CONNECTOR_ID,
  type AgentPermissionPolicyView,
  type CompanionModelView,
  type DesktopCompanionState,
} from '@pet/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import type * as ReactModule from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  findAll,
  flush,
  mount,
  rerender,
  root,
  textOf,
} from '../shared/renderer-test-harness.js';
import type { CompanionAgentView } from '../shared/use-companion.js';
import { FirstRunModelStep } from './FirstRunModelStep.js';
import { FirstRunWorkspaceStep, confirmedWorkspacePath } from './FirstRunWorkspaceStep.js';
import { PET_COPY } from './copy.js';
import { basenameOf, firstRunPending, firstRunStage, firstRunStepLabel } from './first-run.js';

vi.mock('react', async (importOriginal) => {
  const { mockRendererReact } = await import('../shared/renderer-test-harness.js');
  return mockRendererReact(await importOriginal<typeof ReactModule>());
});

const binding = {
  connectorId: COMPANION_MANUAL_CONNECTOR_ID,
  configRevision: 7,
  credentialVersion: 'v1',
};

const manualModel = (over: Partial<CompanionModelView> = {}): CompanionModelView => ({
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

const stateWith = (model: CompanionModelView | undefined): DesktopCompanionState =>
  ({
    version: 1,
    revision: 1,
    source: 'ready',
    mode: 'local-host',
    localAgent: { phase: 'running', error: null },
    baseUrl: 'http://127.0.0.1:4151',
    configRevision: 1,
    connectionId: 'c1',
    phase: 'live',
    confirmedAt: 1,
    pending: [],
    error: null,
    snapshot: {
      protocolVersion: 1,
      epoch: 'e',
      cursor: 1,
      now: 1,
      agent: {
        id: 'a',
        name: '阿蓝',
        profileRevision: 1,
        harness: 'cortico',
        mode: 'model',
        status: 'ready',
        error: null,
      },
      messages: [],
      tasks: [],
      facts: [],
      plugins: [],
      ...(model === undefined ? {} : { model }),
    },
  }) as DesktopCompanionState;

const companionWith = (model: CompanionModelView | undefined): CompanionAgentView =>
  ({
    available: true,
    state: stateWith(model),
    loading: false,
    readError: null,
    notice: null,
    refresh: () => {},
    pickWorkspaceDirectory: async () => ({ ok: true, value: null }),
    useDefaultWorkspace: async () => ({ ok: true, value: null }),
  }) as unknown as CompanionAgentView;

const policy = (over: Partial<AgentPermissionPolicyView> = {}): AgentPermissionPolicyView => ({
  scope: 'workspace-write',
  approval: 'ask',
  networkPolicy: 'ask',
  preset: 'workspace-ask',
  workspaceRoot: null,
  policyEpoch: 1,
  revision: 3,
  ...over,
});

const renderModel = (model: CompanionModelView | undefined, mode: 'local' | 'remote'): string =>
  renderToStaticMarkup(
    <FirstRunModelStep
      companion={companionWith(model)}
      mode={mode}
      complete={async () => true}
      switchRemote={() => {}}
    />,
  );

describe('首次引导 Step 2：双路线与真实状态', () => {
  it('本地默认显示 Magpie 与手动供应商两条路，并给出引导原话', () => {
    const html = renderModel(undefined, 'local');
    expect(html).toContain('data-testid="first-run-model"');
    expect(html).toContain('我需要 Magpie 作为内置模型网关');
    expect(html).toContain('data-testid="first-run-model-magpie"');
    expect(html).toContain('data-testid="first-run-model-manual"');
    expect(html).not.toContain('data-testid="first-run-model-manual-wait"');
  });

  it('已经通过网络测试的模型直接点亮「继续」，不再要求重配', () => {
    const html = renderModel(manualModel(), 'local');
    expect(html).toContain('已检测到可用模型：gpt-4o（OpenAI）。');
    expect(html).toContain('data-testid="first-run-model-continue"');
    expect(/data-testid="first-run-model-continue"[^>]*disabled/.test(html)).toBe(false);
  });

  it('测试证据不是网络或绑定不匹配时不算就绪', () => {
    const synthetic = renderModel(
      manualModel({
        check: { ...manualModel().check, evidence: 'synthetic' },
      }),
      'local',
    );
    expect(synthetic).not.toContain('data-testid="first-run-model-continue"');
    const moved = renderModel(manualModel({ applied: { ...binding, configRevision: 8 } }), 'local');
    expect(moved).not.toContain('data-testid="first-run-model-continue"');
  });

  it('远端模式不提供 Magpie 安装入口，并允许保持远端现状', () => {
    const html = renderModel(undefined, 'remote');
    expect(html).not.toContain('data-testid="first-run-model-magpie"');
    expect(html).toContain('data-testid="first-run-model-manual"');
    expect(html).toContain('data-testid="first-run-model-keep-remote"');
    expect(html).toContain('远端 Agent 的模型由它自己管理。');
  });

  it('进入 Magpie 路线后先说话，再给下拉；页脚只留退回与备选', async () => {
    const companion = {
      ...companionWith(undefined),
      readMagpieCatalog: async () => ({
        ok: false as const,
        error: { code: 'network' as const, retryable: true },
      }),
    } as unknown as CompanionAgentView;
    mount({
      type: FirstRunModelStep,
      props: {
        companion,
        mode: 'local',
        complete: async () => true,
        switchRemote: () => {},
      },
    });
    click(byTestId('first-run-model-magpie'));
    await flush();
    // 图 1 里 Magpie 路线完全没有桌宠说话：这一条就是那个回归。
    expect(textOf(root)).toContain(PET_COPY.firstRunModelMagpiePrompt);
    const back = byTestId('first-run-model-back');
    expect(back.props['aria-label']).toBe(PET_COPY.firstRunModelBack);
    expect(back.props['title']).toBe(PET_COPY.firstRunModelBack);
    expect(textOf([back])).toBe('');
    // 两条退路都在发丝页脚里，不再各占一颗巨型椭圆按钮。
    const footer = findAll(root, (node) => node.props['className'] === 'pet-onboard__footer');
    expect(footer).toHaveLength(1);
    expect(textOf(footer[0]!.children)).toContain(PET_COPY.firstRunModelManual);
  });
});

const renderWorkspace = (
  mode: 'local' | 'remote',
  current: AgentPermissionPolicyView,
  defaultWorkspacePath: string | null = 'C:\\Users\\me\\AppData\\Pet\\workspace',
  complete: (expectedWorkspaceRoot?: string) => Promise<boolean> = async () => true,
): string =>
  renderToStaticMarkup(
    <FirstRunWorkspaceStep
      companion={companionWith(undefined)}
      mode={mode}
      policy={current}
      defaultWorkspacePath={defaultWorkspacePath}
      complete={complete}
    />,
  );

describe('首次引导 Step 3：工作区绑定', () => {
  it('未选择时给出两个入口，并展示完整默认路径而不是只有目录名', () => {
    const html = renderWorkspace('local', policy());
    expect(html).toContain('为我选一个工作区文件夹吧');
    expect(html).toContain('data-testid="first-run-workspace-pick"');
    expect(html).toContain('data-testid="first-run-workspace-default"');
    // 授权之前必须看得见路径落在硬盘哪里：完整路径进路径槽，不再截成 basename。
    expect(html).toContain('data-testid="first-run-workspace-default-hint"');
    expect(html).toContain('C:\\Users\\me\\AppData\\Pet\\workspace');
    expect(html).not.toContain('默认目录：workspace');
    expect(html).toContain('title="C:\\Users\\me\\AppData\\Pet\\workspace"');
    expect(html).toContain(PET_COPY.firstRunWorkspaceDefault);
  });

  it('已绑定后回显目录名与完整路径，并提供继续/重新选择', () => {
    const html = renderWorkspace('local', policy({ workspaceRoot: 'D:\\Projects\\my-notes' }));
    expect(html).toContain('工作区已设置好');
    expect(html).toContain('data-testid="first-run-workspace-preview"');
    expect(html).toContain('D:\\Projects\\my-notes');
    expect(html).toContain('>my-notes</strong>');
    expect(html).toContain('data-testid="first-run-workspace-continue"');
    expect(html).toContain('data-testid="first-run-workspace-repick"');
    expect(html).not.toContain('data-testid="first-run-workspace-pick"');
  });

  it('确认态永远以服务端最新投影为准，不把本机快照当成已确认', () => {
    // 外部（设置台）改了工作区：气泡必须展示真实路径，并把它交给收口命令。
    const html = renderWorkspace('local', policy({ workspaceRoot: 'E:\\moved\\project' }));
    expect(html).toContain('E:\\moved\\project');
    expect(html).not.toContain('D:\\Projects\\my-notes');
    expect(html).toContain('>project</strong>');
    // 服务端还没绑定工作区时不能假装已确认：仍停在选择态。
    const unbound = renderWorkspace('local', policy({ workspaceRoot: null }));
    expect(unbound).toContain('data-testid="first-run-workspace-pick"');
    expect(unbound).not.toContain('data-testid="first-run-workspace-continue"');
  });

  it('本地预览只在保存回执前占位，快照 revision 追平后让位给真实路径', () => {
    const current = policy({ revision: 4, workspaceRoot: 'D:\\Projects\\my-notes' });
    // 回执 revision 更大：预览先显示，用户能立刻看到自己刚选的目录。
    expect(confirmedWorkspacePath({ path: 'F:\\new\\place', revision: 5 }, current)).toBe(
      'F:\\new\\place',
    );
    expect(confirmedWorkspacePath({ path: 'F:/new/place', revision: 5 }, null)).toBe(
      'F:/new/place',
    );
    // 快照追平（>= 回执）：以服务端投影为准，哪怕它与预览不同。
    expect(
      confirmedWorkspacePath(
        { path: 'F:\\new\\place', revision: 5 },
        policy({ revision: 5, workspaceRoot: 'G:\\moved' }),
      ),
    ).toBe('G:\\moved');
    expect(confirmedWorkspacePath(null, current)).toBe('D:\\Projects\\my-notes');
    expect(confirmedWorkspacePath(null, policy({ workspaceRoot: null }))).toBeNull();
  });

  it('首次引导保留 revision 2 的工作区回执，等 revision 3 才提示外部修改', async () => {
    const previous = policy({ workspaceRoot: 'D:/old-workspace', revision: 1 });
    const picked = policy({ workspaceRoot: 'D:/picked-workspace', revision: 2 });
    const latest = policy({ workspaceRoot: 'D:/external-workspace', revision: 3 });
    const pickWorkspaceDirectory = vi.fn().mockResolvedValue({ ok: true, value: picked });
    const complete = vi.fn().mockResolvedValue(true);
    mount({
      type: FirstRunWorkspaceStep,
      props: {
        companion: { ...companionWith(undefined), pickWorkspaceDirectory },
        complete,
        mode: 'local',
        policy: previous,
        defaultWorkspacePath: null,
      },
    });
    click(byTestId('first-run-workspace-repick'));
    await flush();
    click(byTestId('first-run-workspace-pick'));
    await flush();
    expect(pickWorkspaceDirectory).toHaveBeenCalledExactlyOnceWith({ expectedRevision: 1 });
    expect(textOf(byTestId('first-run-workspace-preview').children)).toBe('D:/picked-workspace');
    expect(textOf(root)).not.toContain('工作区已在别处改为');

    rerender({ policy: latest });
    expect(textOf(byTestId('first-run-workspace-preview').children)).toBe('D:/external-workspace');
    expect(textOf(root)).toContain('工作区已在别处改为');
    click(byTestId('first-run-workspace-continue'));
    await flush();
    expect(complete).toHaveBeenCalledExactlyOnceWith('D:/external-workspace');
  });

  it('远端模式只读告知服务端工作区，绝不渲染本机选择器', () => {
    const html = renderWorkspace('remote', policy({ workspaceRoot: '/srv/agent/notes' }));
    expect(html).toContain('远端 Agent 工作区由服务端管理（当前：notes）。');
    expect(html).toContain('data-testid="first-run-workspace-continue"');
    expect(html).toContain(PET_COPY.firstRunWorkspaceRemoteFinish);
    expect(html).not.toContain('data-testid="first-run-workspace-pick"');
    expect(html).not.toContain('data-testid="first-run-workspace-default"');
  });
});

describe('四步进度与重启恢复', () => {
  it('标签固定按第 X/4 步显示，远端模式也不吞步骤', () => {
    expect(firstRunStepLabel('deploy')).toBe('第 1/4 步 · 运行方式');
    expect(firstRunStepLabel('model')).toBe('第 2/4 步 · 模型网关');
    expect(firstRunStepLabel('workspace')).toBe('第 3/4 步 · 工作区');
    expect(firstRunStepLabel('voice')).toBe('第 4/4 步 · 语音（可选）');
  });

  it('持久化标记决定重启后回到哪一步：后一步优先', () => {
    const base = {
      mode: 'local',
      pendingLocalModel: false,
      pendingLocalWorkspace: false,
      pendingLocalVoice: false,
    };
    expect(firstRunStage(base)).toBe('deploy');
    expect(firstRunStage({ ...base, pendingLocalModel: true })).toBe('model');
    expect(firstRunStage({ ...base, pendingLocalModel: true, pendingLocalWorkspace: true })).toBe(
      'workspace',
    );
    expect(
      firstRunStage({
        ...base,
        pendingLocalModel: true,
        pendingLocalWorkspace: true,
        pendingLocalVoice: true,
      }),
    ).toBe('voice');
    expect(firstRunStage({ ...base, mode: 'unset', pendingLocalModel: true })).toBe('deploy');
    expect(basenameOf('C:\\Users\\me\\workspace')).toBe('workspace');
  });

  it('远端重启回到远端自己的步骤，已完成档案不再弹引导', () => {
    const remote = {
      mode: 'remote',
      pendingLocalModel: false,
      pendingLocalWorkspace: false,
      pendingLocalVoice: false,
    };
    // 已完成远端档案：没有任何待补标记，firstRun 不会再占气泡槽。
    expect(firstRunPending(remote)).toBe(false);
    expect(firstRunStage(remote)).toBe('deploy');
    // 填完地址、模型还没收口：重启直接回到 Step 2。
    expect(firstRunStage({ ...remote, pendingRemoteModel: true })).toBe('model');
    // 模型收口、工作区确认还欠着：重启直接回到 Step 3。
    expect(firstRunStage({ ...remote, pendingRemoteWorkspace: true })).toBe('workspace');
  });
});
