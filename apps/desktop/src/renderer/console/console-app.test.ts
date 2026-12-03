import type { ConsolePlugin } from '@pet/contracts';
import type * as ReactModule from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
  click,
  findAll,
  mount,
  root,
  textOf,
  type VNode,
} from '../shared/renderer-test-harness.js';
import { ApprovalNotice } from './console-approvals.js';
import { jumpSelection, type ConsoleShell } from './console-app.js';
import { connectionView } from '../shared/companion-state.js';
import { initialDesktopCompanionState } from './test-state.js';

vi.mock('react', async (importOriginal) => {
  const { mockRendererReact } = await import('../shared/renderer-test-harness.js');
  return mockRendererReact(await importOriginal<typeof ReactModule>());
});

/**
 * 侧栏底部那一行说的是连接事实，不是本地运行状态：
 * 源停用、断线、连接中各有各的说法，谁也不能冒充「已连接」。
 */
describe('连接状态行', () => {
  it('未配置时是未连接，语气中性', () => {
    const state = { ...initialDesktopCompanionState(), source: 'ready' as const };
    expect(connectionView(state)).toEqual({ tone: 'muted', label: '未连接', detail: null });
  });

  it('断线要说当前状态未知，不能把上次的运行当成现在', () => {
    const view = connectionView({
      ...initialDesktopCompanionState(),
      source: 'ready',
      phase: 'offline',
    });
    expect(view.tone).toBe('danger');
    expect(view.detail).toContain('当前状态未知');
  });

  it('源被停用与连接状态正交：即便 phase 仍是 offline 也只说停用', () => {
    const view = connectionView({
      ...initialDesktopCompanionState(),
      source: 'disabled',
      phase: 'offline',
    });
    expect(view.label).toBe('连接组件已停用');
    expect(view.detail).toContain('插件页恢复');
  });

  it('连接中带上是哪一台主机，不写成已连接', () => {
    const view = connectionView({
      ...initialDesktopCompanionState(),
      source: 'ready',
      phase: 'connecting',
      baseUrl: 'http://127.0.0.1:4120',
    });
    expect(view.tone).toBe('warn');
    expect(view.detail).toContain('127.0.0.1:4120');
  });
});

function button(text: string): VNode {
  const found = findAll(root, (node) => node.tag === 'button' && textOf(node.children) === text);
  expect(found, text).toHaveLength(1);
  return found[0]!;
}

function mountNotice(
  agentCount: number,
  pluginCount: number,
): { agent: () => void; plugin: () => void } {
  const agent = vi.fn();
  const plugin = vi.fn();
  mount({
    type: ApprovalNotice,
    props: { agentCount, pluginCount, onOpenAgent: agent, onOpenPlugin: plugin },
  });
  return { agent, plugin };
}

/**
 * 顶部提示只负责带路：Agent 的待审批在 Agent 连接页，插件审批在权限页。
 * 两类同时存在时各给一枚按钮——合并成一条只会把其中一类藏起来。
 */
describe('顶部审批提示', () => {
  it('两类并存时播报总数，并分别带去 Agent 审批与插件审批', () => {
    const calls = mountNotice(2, 3);
    expect(textOf(root)).toContain('有 5 个请求等待审批');
    expect(textOf(root)).toContain('Agent 2 个、插件 3 个');
    click(button('Agent 审批（2）'));
    expect(calls.agent).toHaveBeenCalledOnce();
    expect(calls.plugin).not.toHaveBeenCalled();
    click(button('插件审批（3）'));
    expect(calls.plugin).toHaveBeenCalledOnce();
  });

  it('只有 Agent 待审批时说明数量，去处理走 Agent 那条', () => {
    const calls = mountNotice(4, 0);
    expect(textOf(root)).toContain('有 4 个 Agent 操作等待审批');
    expect(textOf(root)).not.toContain('插件');
    click(button('去处理'));
    expect(calls.agent).toHaveBeenCalledOnce();
    expect(calls.plugin).not.toHaveBeenCalled();
  });

  it('只有插件待审批时说明数量，去处理走插件那条', () => {
    const calls = mountNotice(0, 2);
    expect(textOf(root)).toContain('有 2 个插件请求等待审批');
    click(button('去处理'));
    expect(calls.plugin).toHaveBeenCalledOnce();
    expect(calls.agent).not.toHaveBeenCalled();
  });

  it('没有待审批时不占位', () => {
    mountNotice(0, 0);
    expect(textOf(root)).toBe('');
    expect(findAll(root, (node) => node.props['className'] === 'console-notice')).toEqual([]);
  });
});

/**
 * 配置面板是盖在当前页上的浮层，不是另一个页面；跳转必须把它一起收掉，
 * 否则点完「去处理」正文仍被旧面板占着。
 */
describe('设置台切页', () => {
  const plugin = { owner: { pluginId: 'demo' } } as unknown as ConsolePlugin;
  const opened: ConsoleShell = { view: 'plugins', configuring: plugin };

  it('配置面板打开时跳插件权限页，面板立即收起', () => {
    expect(jumpSelection(opened, 'permissions')).toEqual({
      view: 'permissions',
      configuring: null,
    });
  });

  it('工作区与权限已并入 Agent 连接：旧路由不再单独成页', () => {
    expect(jumpSelection(opened, 'agent-permissions')).toBe(opened);
  });

  it('无法识别的目标不改变现状', () => {
    expect(jumpSelection(opened, 'not-a-view')).toBe(opened);
  });
});
