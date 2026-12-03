import {
  errorMessage,
  makeError,
  type AgentPermissionPolicyView,
  type DesktopCompanionBridge,
  type DesktopCompanionState,
  type Result,
} from '@pet/contracts';
import { readFileSync } from 'node:fs';
import type * as ReactModule from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  fire,
  flush,
  maybeTestId,
  mount,
  rerender,
  textOf,
} from '../shared/renderer-test-harness.js';
import { PetMenu, type PetMenuPreset, type PetMenuProps } from './PetMenu.js';
import { PetApp } from './App.js';
import { parseCssRules } from './contrast.js';

const base: PetMenuProps = {
  name: '小蓝',
  quitDisabled: false,
  onQuit: () => {},
};
const menuPreset: PetMenuPreset = {
  preset: 'workspace-ask',
  risky: false,
  connectionId: 'A',
  agentId: 'agent',
  epoch: 'epoch',
  targetKey: 'A:agent:epoch',
  revision: 7,
  networkPolicy: 'deny',
};
const menuBaseline = {
  expectedConnectionId: 'A',
  expectedAgentId: 'agent',
  expectedEpoch: 'epoch',
  targetKey: 'A:agent:epoch',
  expectedRevision: 7,
  policy: { revision: 7, networkPolicy: 'deny' },
};
const savePreset = async () => ({ ok: true }) as const;
const render = (props: Partial<PetMenuProps> = {}) =>
  renderToStaticMarkup(<PetMenu {...base} {...props} />);
function button(html: string, id: string): string {
  const found = html
    .match(/<button[^>]*>/g)
    ?.find((entry) => entry.includes(`data-testid="${id}"`));
  expect(found, id).toBeDefined();
  return found ?? '';
}
/** 按 data-testid 取真实标签，用于断言 title/disabled 这类逐元素属性。 */
function tag(html: string, id: string): string {
  const match = new RegExp('<[a-z]+[^>]*data-testid="' + id + '"[^>]*>').exec(html);
  expect(match, id).not.toBeNull();
  return match?.[0] ?? '';
}

vi.mock('react', async (importOriginal) => {
  const { mockRendererReact } = await import('../shared/renderer-test-harness.js');
  return mockRendererReact(await importOriginal<typeof ReactModule>());
});

describe('桌宠右键菜单权限写入', () => {
  afterEach(() => mount(<div />));

  it('拒绝旧确认，保存中收起选项，并显示服务返回的错误和断线状态', async () => {
    const policy: AgentPermissionPolicyView = {
      preset: 'workspace-ask',
      scope: 'workspace-write',
      approval: 'ask',
      networkPolicy: 'deny',
      workspaceRoot: 'D:\\Projects\\dsh-pet',
      policyEpoch: 1,
      revision: 7,
    };
    let state: DesktopCompanionState = {
      version: 1,
      revision: 1,
      source: 'ready',
      mode: 'local-host',
      localAgent: { phase: 'running', error: null },
      baseUrl: '',
      configRevision: 1,
      connectionId: 'A',
      phase: 'live',
      confirmedAt: 1,
      snapshot: {
        protocolVersion: 1,
        epoch: 'epoch',
        cursor: 1,
        now: 1,
        agent: {
          id: 'agent',
          name: '小蓝',
          profileRevision: 1,
          harness: 'cortico',
          mode: 'scripted',
          status: 'ready',
          error: null,
        },
        messages: [],
        facts: [],
        tasks: [],
        plugins: [],
        agentPolicy: policy,
      },
      pending: [],
      error: null,
    };
    let changed = (): void => {};
    let finishSave!: (result: Result<AgentPermissionPolicyView>) => void;
    const updateAgentPolicy = vi.fn(
      () => new Promise<Result<AgentPermissionPolicyView>>((resolve) => (finishSave = resolve)),
    );
    const bridge = {
      version: 1,
      getState: async () => ({ ok: true, value: state }),
      onChanged: (listener) => {
        changed = listener;
        return () => {};
      },
      getDeploymentChoice: async () => ({ ok: true, value: { mode: 'local', timestamp: 1 } }),
      onDeploymentChoiceChanged: () => () => {},
      updateAgentPolicy,
    } satisfies Partial<DesktopCompanionBridge>;
    vi.stubGlobal('window', {
      petCompanion: bridge,
      matchMedia: () => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    mount(<PetApp />);
    await flush();
    fire(byTestId('pet-avatar'), 'onKeyDown', { key: 'ContextMenu', preventDefault: vi.fn() });
    await flush();
    click(byTestId('pet-menu-permissions'));
    await flush();
    click(byTestId('pet-menu-preset-full-access'));
    await flush();
    const oldConfirm = byTestId('pet-menu-preset-confirm');

    state = {
      ...state,
      revision: 2,
      snapshot: { ...state.snapshot!, agentPolicy: { ...policy, revision: 8 } },
    };
    changed();
    await flush();
    expect(maybeTestId('pet-menu-preset-confirm')).toBeNull();
    click(oldConfirm);
    await flush();
    expect(updateAgentPolicy).not.toHaveBeenCalled();
    expect(textOf([byTestId('pet-menu-permissions-error')])).toBe(
      '连接或权限设置已变化，请重新操作。',
    );

    click(byTestId('pet-menu-preset-full-access'));
    await flush();
    const nextConfirm = byTestId('pet-menu-preset-confirm');
    state = { ...state, revision: 3, connectionId: 'B' };
    changed();
    await flush();
    expect(maybeTestId('pet-menu-preset-confirm')).toBeNull();
    click(nextConfirm);
    await flush();
    expect(updateAgentPolicy).not.toHaveBeenCalled();

    click(byTestId('pet-menu-preset-full-access'));
    await flush();
    const previousOwnerConfirm = byTestId('pet-menu-preset-confirm');
    state = {
      ...state,
      revision: 4,
      snapshot: { ...state.snapshot!, agent: { ...state.snapshot!.agent, id: 'agent-b' } },
    };
    changed();
    await flush();
    expect(maybeTestId('pet-menu-preset-confirm')).toBeNull();
    click(previousOwnerConfirm);
    await flush();
    expect(updateAgentPolicy).not.toHaveBeenCalled();

    click(byTestId('pet-menu-preset-workspace-auto'));
    await flush();
    expect(updateAgentPolicy).toHaveBeenCalledExactlyOnceWith({
      connectionId: 'B',
      expectedAgentId: 'agent-b',
      expectedEpoch: 'epoch',
      command: {
        scope: 'workspace-write',
        approval: 'auto-workspace',
        networkPolicy: 'deny',
        expectedRevision: 8,
      },
    });
    const saving = byTestId('pet-menu-permissions');
    expect(saving.props['disabled']).toBe(true);
    expect(saving.props['aria-busy']).toBe(true);
    expect(maybeTestId('pet-menu-permissions-picker')).toBeNull();

    const error = makeError('conflict');
    finishSave({ ok: false, error });
    await flush();
    expect(textOf([byTestId('pet-menu-permissions-error')])).toBe(errorMessage(error));
    expect(byTestId('pet-menu-permissions').props['disabled']).toBe(false);

    state = { ...state, revision: 5, phase: 'offline' };
    changed();
    await flush();
    const workspace = byTestId('pet-menu-workspace');
    expect(workspace.props['disabled']).toBe(true);
    expect(workspace.props['title']).toBe('连接断开时不能更换工作区');
    const permissions = byTestId('pet-menu-permissions');
    expect(permissions.props['disabled']).toBe(true);
    expect(permissions.props['title']).toBe('连接断开时不能修改权限');
    expect(textOf([permissions])).toContain('协作');
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('紧凑菜单投影真实动作', () => {
  it('按保存的顺序显示六项快捷操作，过滤语音、重复和未知项', () => {
    const selected = [
      'hide',
      'dress',
      'voice',
      'chat',
      'theme',
      'unknown',
      'sound',
      'roam',
      'hide',
    ];
    const html = render({
      quickActions: selected,
      roamMode: 'off',
      roamPending: true,
      onToggleRoam: vi.fn(),
      onOpenPetSettings: vi.fn(),
      onHide: vi.fn(),
    });
    expect(
      [...html.matchAll(/class="pet-menu__tile" data-testid="pet-menu-([^"]+)"/g)].map(
        (match) => match[1],
      ),
    ).toEqual(['hide', 'dress', 'chat', 'theme', 'sound', 'roam']);
    expect(button(html, 'pet-menu-roam')).toContain('aria-label="开启走动"');
    expect(button(html, 'pet-menu-roam')).toContain('aria-pressed="false"');
    expect(button(html, 'pet-menu-roam')).toContain('disabled');
    expect(button(html, 'pet-menu-dress')).toContain('aria-label="更换形象"');
    expect(button(html, 'pet-menu-hide')).toContain('aria-label="隐藏桌宠"');
    const walking = render({ quickActions: ['roam'], roamMode: 'free', onToggleRoam: vi.fn() });
    expect(button(walking, 'pet-menu-roam')).toContain('aria-label="暂停走动"');
    expect(button(walking, 'pet-menu-roam')).toContain('aria-pressed="true"');
  });

  it('快捷操作为空时仍保留设置和退出', () => {
    for (const quickActions of [[], ['voice', 'unknown']]) {
      const html = render({ quickActions });
      expect(html).not.toContain('pet-menu__grid');
      expect(button(html, 'pet-settings')).toBeDefined();
      expect(button(html, 'pet-quit')).not.toContain('disabled');
    }
  });

  it('日常四格是聊天、明暗、音效与设置；装扮与语音不在共享组合里', () => {
    const html = render({ chatOpen: false, onChat: () => {}, appearance: 'light' });
    for (const id of ['pet-menu-chat', 'pet-menu-theme', 'pet-settings']) {
      expect(html).toContain(`data-testid="${id}"`);
    }
    expect(html).not.toContain('pet-menu-voice');
    expect(html).not.toContain('pet-menu-appearance');
    expect(html).not.toContain('字幕');
    expect(html).not.toContain('Coopanion');
  });

  it('没有连接与没有本机呈现时明确禁用，不伪造已开启状态', () => {
    const html = render();
    for (const id of ['pet-menu-chat', 'pet-menu-theme', 'pet-menu-sound']) {
      const tag = button(html, id);
      expect(tag).toContain('disabled');
      expect(tag).not.toContain('aria-pressed=');
    }
    // 暂停与引导两条旧入口在共享组合里根本不存在。
    expect(html).not.toContain('pet-menu-pause');
    expect(html).not.toContain('pet-guide');
  });

  it('开关来自父级投影，等待回执时不接受重复操作', () => {
    const html = render({
      chatOpen: true,
      onChat: () => {},
      appearance: 'dark',
      onToggleAppearance: () => {},
      soundEnabled: false,
      onToggleSound: () => {},
      soundPending: true,
    });
    expect(button(html, 'pet-menu-chat')).toContain('aria-pressed="true"');
    expect(button(html, 'pet-menu-theme')).toContain('aria-label="切换为浅色"');
    expect(button(html, 'pet-menu-sound')).toContain('aria-pressed="false"');
    expect(button(html, 'pet-menu-sound')).toContain('aria-label="开启音效"');
    expect(button(html, 'pet-menu-sound')).toContain('disabled');
  });

  it('停止这次回应只在能停时出现，且不等同于取消任务', () => {
    const action = vi.fn();
    const html = render({ canStop: true, stopping: true, onStop: action, onClose: action });
    expect(button(html, 'pet-stop')).toContain('disabled');
    expect(html).toContain('pet-menu-close');
    expect(action).not.toHaveBeenCalled();
    expect(render()).not.toContain('data-testid="pet-stop"');
  });

  it('设置仍由既有 launcher 决定可用性，名字不造默认值且保留完整 title', () => {
    expect(button(render(), 'pet-settings')).toContain('disabled');
    const open = vi.fn();
    vi.stubGlobal('window', { petSettings: { open } });
    expect(button(render(), 'pet-settings')).not.toContain('disabled');
    expect(open).not.toHaveBeenCalled();
    const name = '一个很长但真实的桌宠名字';
    expect(render({ name })).toContain(`title="${name}"`);
    expect(render({ name: null })).not.toContain('data-testid="pet-name"');
    expect(render({ name: null })).not.toContain('小蓝');
  });

  it('连接状态与名字分成两行，连接没说就不占位', () => {
    expect(render({ connectionLabel: '已连接' })).toContain('data-testid="pet-menu-connection"');
    expect(render()).not.toContain('data-testid="pet-menu-connection"');
  });

  it('参考尺寸与键盘焦点规则独立于明暗主题，减少动画明确覆盖', () => {
    const css = readFileSync(new URL('./pet.css', import.meta.url), 'utf8');
    const rules = parseCssRules(css);
    const rule = (selector: string) =>
      rules.find((item) => item.selector === selector && item.conditions.length === 0)
        ?.declarations;
    const panels = rules.filter(
      (item) => item.selector === '.pet-root__panel' && item.conditions.length === 0,
    );
    expect(panels.at(-1)?.declarations['width']).toBe('min(240px, calc(100% - 24px))');
    expect(rule('.pet-menu')?.['min-height']).toBe('165px');
    expect(rule('.pet-menu__header')?.['flex']).toBe('0 0 39px');
    expect(rule('.pet-menu__grid')?.['grid-template-columns']).toBe('repeat(3, minmax(0, 1fr))');
    expect(rule('.pet-menu__tile')?.['width']).toBe('46px');
    expect(rule('.pet-menu__tile')?.['height']).toBe('46px');
    expect(rule('.pet-menu__context-row')?.['display']).toBe('flex');
    expect(rule('.pet-menu__context-row')?.['align-items']).toBe('center');
    expect(rule('.pet-menu__context-row')?.['justify-content']).toBe('space-between');
    expect(rule('.pet-menu__context-row')?.['gap']).toBe('6px');
    expect(rule('.pet-menu__context-text')?.['text-overflow']).toBe('ellipsis');
    expect(rule('.pet-menu__preset')?.['min-height']).toBe('28px');
    expect(rule('.pet-menu__tile:focus-visible')?.['outline']).toContain('solid');
    expect(
      rules.some(
        (item) =>
          item.selector === '.pet-menu' &&
          item.conditions.some((condition) => condition.includes('prefers-reduced-motion')) &&
          item.declarations['animation']?.includes('none'),
      ),
    ).toBe(true);
  });
});

describe('工作区与权限同一行', () => {
  const workspace = { name: 'dsh-pet', path: 'D:\\Projects\\dsh-pet' };

  it('工作区在左、权限在右，旧的独立图标按钮与两行结构都不再出现', () => {
    const html = render({
      workspace,
      preset: menuPreset,
      onChangeWorkspace: () => {},
      onSelectPreset: savePreset,
    });
    expect(html).toContain('class="pet-menu__context-row"');
    const row = /<div class="pet-menu__context-row">([\s\S]*?)<\/div>/.exec(html)?.[0] ?? '';
    expect(row).toContain('data-testid="pet-menu-workspace"');
    expect(row).toContain('data-testid="pet-menu-permissions"');
    expect(row.indexOf('pet-menu-workspace')).toBeLessThan(row.indexOf('pet-menu-permissions'));
    for (const id of [
      'pet-menu-workspace-row',
      'pet-menu-permissions-row',
      'pet-menu-workspace-change',
      'pet-menu-permissions-open',
    ]) {
      expect(html).not.toContain(`data-testid="${id}"`);
    }
    // 双向箭头与滑块的旧图标不能再残留。
    expect(html).not.toContain('M4 8h14m-3.5-3.5L18 8l-3.5 3.5');
    expect(html).not.toContain('M4 8h8M16 8h4');
  });

  it('工作区按钮本身就是动作：目录名截断显示，完整路径只进 title', () => {
    const change = vi.fn();
    const html = render({ workspace, onChangeWorkspace: change });
    const button = tag(html, 'pet-menu-workspace');
    expect(button).toContain('title="D:\\Projects\\dsh-pet"');
    expect(button).not.toContain('disabled');
    expect(button).toContain('aria-label="dsh-pet（更换工作区目录）"');
    expect(html).toContain('>dsh-pet</span>');
    // 文件夹是真实的 SVG，不是 emoji。
    expect(html).toContain('M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.5h8.5');
    expect(html).toContain('data-testid="pet-menu-workspace-name"');

    mount(<PetMenu {...base} workspace={workspace} onChangeWorkspace={change} />);
    click(byTestId('pet-menu-workspace'));
    expect(change).toHaveBeenCalledOnce();
  });

  it('远端可用时仍可点，名称说明它打开的是设置', () => {
    const change = vi.fn();
    mount(
      <PetMenu
        {...base}
        workspace={{ name: '远端工作区', path: null, actionLabel: '查看远端工作区设置' }}
        onChangeWorkspace={change}
      />,
    );
    const action = byTestId('pet-menu-workspace');
    expect(action.props['disabled']).toBe(false);
    expect(action.props['title']).toBe('查看远端工作区设置');
    expect(action.props['aria-label']).toBe('远端工作区（查看远端工作区设置）');
    click(action);
    expect(change).toHaveBeenCalledOnce();
  });

  it('离线、没读到策略或切换中时工作区按钮禁用并如实说明', () => {
    const offline = render({
      workspace: {
        name: '远端工作区',
        path: null,
        disabledReason: '连接断开时不能查看远端工作区设置。',
      },
      onChangeWorkspace: () => {},
    });
    const button = tag(offline, 'pet-menu-workspace');
    expect(button).toContain('disabled');
    expect(button).toContain('title="连接断开时不能查看远端工作区设置。"');
    const busy = render({
      workspace: { ...workspace, changing: true },
      onChangeWorkspace: () => {},
    });
    expect(tag(busy, 'pet-menu-workspace')).toContain('aria-busy="true"');
    // 没有回调时按钮同样按不动，但不编一个假动作。
    expect(tag(render({ workspace }), 'pet-menu-workspace')).toContain('disabled');
  });

  it('权限按钮用短标签说明当前档位，并带展开语义与风险标记', () => {
    const cases = [
      ['workspace-ask', '协作', false],
      ['workspace-auto', '自动', false],
      ['full-access', '完整权限', true],
      ['safe-readonly', '只读安全', false],
      ['custom', '自定义', false],
    ] as const;
    for (const [preset, label, risky] of cases) {
      const html = render({ preset: { ...menuPreset, preset, risky }, onSelectPreset: savePreset });
      const button = tag(html, 'pet-menu-permissions');
      expect(button).toContain(`data-risky="${risky ? 'true' : 'false'}"`);
      expect(button).toContain('aria-haspopup="menu"');
      expect(button).toContain('aria-expanded="false"');
      expect(html).toContain(`data-testid="pet-menu-permissions-label">${label}</span>`);
      // 还没点开：面板不占位。
      expect(html).not.toContain('data-testid="pet-menu-permissions-picker"');
    }
    const unavailable = render({ preset: menuPreset });
    expect(tag(unavailable, 'pet-menu-permissions')).toContain('disabled');
  });

  it('点击权限在原地展开三档，当前项被标记，且不跳设置页', async () => {
    const open = vi.fn();
    vi.stubGlobal('window', { petSettings: { open } });
    try {
      mount(<PetMenu {...base} preset={menuPreset} onSelectPreset={savePreset} />);
      expect(maybeTestId('pet-menu-permissions-picker')).toBeNull();
      click(byTestId('pet-menu-permissions'));
      await flush();
      expect(byTestId('pet-menu-permissions-picker').props['role']).toBe('menu');
      expect(byTestId('pet-menu-permissions').props['aria-expanded']).toBe(true);
      expect(byTestId('pet-menu-preset-workspace-ask').props['data-active']).toBe('true');
      expect(byTestId('pet-menu-preset-workspace-ask').props['aria-checked']).toBe(true);
      expect(byTestId('pet-menu-preset-workspace-auto').props['data-active']).toBe('false');
      expect(textOf([byTestId('pet-menu-preset-workspace-ask')])).toContain('协作');
      expect(textOf([byTestId('pet-menu-preset-workspace-auto')])).toContain('自动');
      expect(textOf([byTestId('pet-menu-preset-full-access')])).toContain('完整权限');
      expect(open).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('选协作或自动直接提交预设，成功后收起面板', async () => {
    const select = vi.fn(savePreset);
    mount(<PetMenu {...base} preset={menuPreset} onSelectPreset={select} />);
    click(byTestId('pet-menu-permissions'));
    await flush();
    click(byTestId('pet-menu-preset-workspace-auto'));
    await flush();
    expect(select).toHaveBeenCalledExactlyOnceWith('workspace-auto', menuBaseline);
    expect(maybeTestId('pet-menu-permissions-picker')).toBeNull();
  });

  it('没改成时面板不收起，并在原地用 role=alert 说明', async () => {
    const select = vi.fn(async () => ({ ok: false, error: '工作区路径不可用。' }) as const);
    mount(<PetMenu {...base} preset={menuPreset} onSelectPreset={select} />);
    click(byTestId('pet-menu-permissions'));
    await flush();
    click(byTestId('pet-menu-preset-workspace-ask'));
    await flush();
    expect(select).toHaveBeenCalledOnce();
    const alert = byTestId('pet-menu-permissions-error');
    expect(alert.props['role']).toBe('alert');
    expect(textOf([alert])).toBe('工作区路径不可用。');
    expect(maybeTestId('pet-menu-permissions-picker')).not.toBeNull();
  });

  it('完整权限先二次确认，确认后才带 confirmFullAccess 提交；取消不发请求', async () => {
    const select = vi.fn(savePreset);
    mount(<PetMenu {...base} preset={menuPreset} onSelectPreset={select} />);
    click(byTestId('pet-menu-permissions'));
    await flush();
    click(byTestId('pet-menu-preset-full-access'));
    await flush();
    expect(select).not.toHaveBeenCalled();
    expect(textOf([byTestId('pet-menu-preset-confirm-row')])).toContain(
      '允许工作区外路径与系统命令',
    );
    click(byTestId('pet-menu-preset-cancel'));
    await flush();
    expect(maybeTestId('pet-menu-preset-confirm-row')).toBeNull();
    expect(select).not.toHaveBeenCalled();

    click(byTestId('pet-menu-preset-full-access'));
    await flush();
    click(byTestId('pet-menu-preset-confirm'));
    await flush();
    expect(select).toHaveBeenCalledExactlyOnceWith('full-access', {
      ...menuBaseline,
      confirmFullAccess: true,
    });
    expect(maybeTestId('pet-menu-permissions-picker')).toBeNull();
  });

  it('Escape 逐层关闭：确认条 → 权限面板 → 菜单，其他键不越权', async () => {
    const close = vi.fn();
    mount(<PetMenu {...base} preset={menuPreset} onSelectPreset={savePreset} onClose={close} />);
    click(byTestId('pet-menu-permissions'));
    await flush();
    click(byTestId('pet-menu-preset-full-access'));
    await flush();

    const stopPropagation = vi.fn();
    fire(byTestId('pet-menu'), 'onKeyDown', { key: 'Enter', stopPropagation });
    expect(stopPropagation).not.toHaveBeenCalled();

    fire(byTestId('pet-menu'), 'onKeyDown', { key: 'Escape', stopPropagation });
    await flush();
    expect(maybeTestId('pet-menu-preset-confirm-row')).toBeNull();
    expect(maybeTestId('pet-menu-permissions-picker')).not.toBeNull();
    expect(close).not.toHaveBeenCalled();

    fire(byTestId('pet-menu'), 'onKeyDown', { key: 'Escape', stopPropagation });
    await flush();
    expect(maybeTestId('pet-menu-permissions-picker')).toBeNull();
    expect(close).not.toHaveBeenCalled();

    fire(byTestId('pet-menu'), 'onKeyDown', { key: 'Escape', stopPropagation });
    expect(close).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledTimes(3);
  });

  it.each([
    { connectionId: 'B' },
    { revision: 8 },
    { agentId: 'agent-b', targetKey: 'A:agent-b:epoch' },
    { epoch: 'epoch-b', targetKey: 'A:agent:epoch-b' },
  ])('连接或版本变化时作废完整权限确认 %o', async (change) => {
    const select = vi.fn(savePreset);
    mount(<PetMenu {...base} preset={menuPreset} onSelectPreset={select} />);
    click(byTestId('pet-menu-permissions'));
    await flush();
    click(byTestId('pet-menu-preset-full-access'));
    await flush();
    expect(byTestId('pet-menu-preset-confirm')).toBeDefined();

    rerender({ preset: { ...menuPreset, ...change } }, () => {
      expect(maybeTestId('pet-menu-preset-confirm')).toBeNull();
    });
    rerender({ preset: menuPreset });
    expect(maybeTestId('pet-menu-preset-confirm')).toBeNull();
    expect(select).not.toHaveBeenCalled();
  });

  it.each([
    { presetChanges: { disabledReason: '连接断开时不能修改权限' }, busy: false },
    { presetChanges: { busy: true }, busy: true },
  ])('断线或保存中禁用权限按钮并收起面板 %o', async ({ presetChanges, busy }) => {
    mount(<PetMenu {...base} preset={menuPreset} onSelectPreset={savePreset} />);
    click(byTestId('pet-menu-permissions'));
    await flush();
    click(byTestId('pet-menu-preset-full-access'));
    await flush();

    rerender({ preset: { ...menuPreset, ...presetChanges } });
    const button = byTestId('pet-menu-permissions');
    expect(button.props['disabled']).toBe(true);
    expect(button.props['aria-busy']).toBe(busy);
    expect(button.props['aria-expanded']).toBe(false);
    if (!busy) expect(button.props['title']).toBe('连接断开时不能修改权限');
    expect(textOf([button])).toContain('协作');
    expect(maybeTestId('pet-menu-permissions-picker')).toBeNull();

    rerender({ preset: menuPreset });
    expect(maybeTestId('pet-menu-permissions-picker')).toBeNull();
  });

  it('没有权限投影时不画权限按钮，也不再出现模型选择与插件设置', () => {
    const html = render({ workspace });
    expect(html).not.toContain('data-testid="pet-menu-permissions"');
    for (const id of [
      'pet-menu-model-row',
      'pet-menu-model-toggle',
      'pet-menu-model-list',
      'pet-menu-plugin-settings',
    ]) {
      expect(html).not.toContain(`data-testid="${id}"`);
    }
  });

  it('有未完成首启且被收起时给出「继续首次配置」，没有就完全不出现', () => {
    const resume = vi.fn();
    const html = render({ onResumeFirstRun: resume });
    expect(button(html, 'pet-menu-resume-first-run')).toContain('type="button"');
    expect(html).toContain('>继续首次配置</button>');
    expect(resume).not.toHaveBeenCalled();
    expect(render()).not.toContain('data-testid="pet-menu-resume-first-run"');
  });
});
