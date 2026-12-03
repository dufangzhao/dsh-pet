import type {
  AgentSkillCatalogEntry,
  ConsolePlugin,
  ConsoleSnapshot,
  DesktopCompanionState,
} from '@pet/contracts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { CompanionView } from '../../shared/use-companion.js';
import { initialDesktopCompanionState } from '../test-state.js';
import { AgentSkillsCard, groupSkills, skillOverlap } from './AgentSkillsCard.js';
import { PluginsPage } from './plugins.js';

/**
 * 技能卡只守四条：三级顺序固定；同名覆盖提示说清谁盖住谁；
 * 校验失败的技能行内报错且开关锁定；远端模式不能打开本机目录。
 */
const noop = (): void => undefined;

const skill = (over: Partial<AgentSkillCatalogEntry> = {}): AgentSkillCatalogEntry => ({
  name: 'pet-avatar-creator',
  description: '从设定图生成形象包。',
  sourceTier: 'builtin',
  enabled: true,
  valid: true,
  ...over,
});

const state = (over: Partial<DesktopCompanionState> = {}): DesktopCompanionState => ({
  ...initialDesktopCompanionState(),
  source: 'ready',
  mode: 'local-host',
  phase: 'live',
  connectionId: 'c1',
  snapshot: {
    protocolVersion: 1,
    epoch: 'e',
    cursor: 1,
    now: 1,
    agent: {
      id: 'agent-1',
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
    skills: [skill()],
  },
  ...over,
});

function companion(over: Partial<CompanionView> = {}): CompanionView {
  return {
    available: true,
    state: state(),
    loading: false,
    readError: null,
    notice: null,
    refresh: noop,
    readSkills: async () => ({ ok: true, value: { skills: [skill()], revision: 1 } }),
    toggleSkill: async () => ({ ok: true, value: { skills: [skill()], revision: 2 } }),
    openUserSkillsDirectory: async () => ({ ok: true, value: null }),
    ...over,
  } as CompanionView;
}

function render(over: Partial<CompanionView> = {}): string {
  return renderToStaticMarkup(<AgentSkillsCard companion={companion(over)} notify={noop} />);
}

function tag(html: string, testId: string): string {
  const match = new RegExp('<[^>]*data-testid="' + testId + '"[^>]*>').exec(html);
  return match?.[0] ?? '';
}

describe('技能目录分组', () => {
  it('固定三级顺序：工作区、用户、内置', () => {
    const groups = groupSkills([
      skill({ name: 'b-builtin', sourceTier: 'builtin' }),
      skill({ name: 'a-workspace', sourceTier: 'workspace' }),
      skill({ name: 'c-user', sourceTier: 'user' }),
    ]);
    expect(groups.map((group) => group.tier)).toEqual(['workspace', 'user', 'builtin']);
    expect(groups[0]?.entries[0]?.name).toBe('a-workspace');
  });

  it('同名跨层时高层覆盖低层', () => {
    const workspace = skill({ name: 'same', sourceTier: 'workspace' });
    const builtin = skill({ name: 'same', sourceTier: 'builtin' });
    const all = [workspace, builtin];
    expect(skillOverlap(all, workspace)).toBe('covers');
    expect(skillOverlap(all, builtin)).toBe('covered');
    expect(skillOverlap([workspace], workspace)).toBeNull();
  });

  it('无效的工作区技能不会覆盖同名内置条目', () => {
    const invalid = skill({ name: 'same', sourceTier: 'workspace', valid: false });
    const builtin = skill({ name: 'same', sourceTier: 'builtin' });
    const skills = [invalid, builtin];
    expect(skillOverlap(skills, invalid)).toBeNull();
    expect(skillOverlap(skills, builtin)).toBeNull();
    const html = render({
      state: state({ snapshot: { ...state().snapshot!, skills } }),
    });
    expect(html).toContain('skill-row-workspace-same');
    expect(html).toContain('skill-row-builtin-same');
    expect(html).not.toContain('>覆盖下级<');
    expect(html).not.toContain('>已被上级覆盖<');
  });
});

describe('技能卡', () => {
  it('三级标题与内置技能都在，开关可读', () => {
    const html = render();
    expect(html).toContain('data-testid="skills-card"');
    expect(html).toContain('data-testid="skills-refresh"');
    expect(html).toContain('data-testid="skills-open-user-dir"');
    expect(html).toContain('data-testid="skills-tier-workspace"');
    expect(html).toContain('data-testid="skills-tier-user"');
    expect(html).toContain('data-testid="skills-tier-builtin"');
    expect(html).toContain('data-testid="skill-row-builtin-pet-avatar-creator"');
    expect(html).toContain('pet-avatar-creator');
    expect(html).toContain('data-testid="skill-toggle-builtin-pet-avatar-creator"');
    expect(html).toContain('已启用');
    expect(html).toContain('内置');
  });

  it('用户技能为空时给出放目录再刷新的说明', () => {
    const html = render();
    expect(html).toContain('将含 SKILL.md 的目录放入用户技能文件夹后点击刷新即可加载。');
  });

  it('校验失败的技能行内报错，开关锁定为关闭', () => {
    const html = render({
      state: state({
        snapshot: {
          ...state().snapshot!,
          skills: [
            skill({
              name: 'broken',
              valid: false,
              enabled: false,
              error: '缺少 frontmatter description',
            }),
          ],
        },
      }),
    });
    expect(html).toContain('校验失败');
    expect(html).toContain('缺少 frontmatter description');
    expect(html).toContain('role="alert"');
    const toggle = tag(html, 'skill-toggle-builtin-broken');
    expect(toggle).toContain('disabled');
    expect(toggle).not.toContain('checked');
  });

  it('远端模式不能打开本机技能目录，并说明原因', () => {
    const html = render({ state: state({ mode: 'remote' }) });
    const button = tag(html, 'skills-open-user-dir');
    expect(button).toContain('disabled');
    expect(button).toContain('远端模式的技能目录在服务端机器上');
  });

  it('断线时开关与目录动作都不可用', () => {
    const html = render({ state: state({ phase: 'offline' }) });
    expect(tag(html, 'skill-toggle-builtin-pet-avatar-creator')).toContain('disabled');
    expect(tag(html, 'skills-open-user-dir')).toContain('disabled');
  });

  it('同名覆盖提示出现在行内', () => {
    const html = render({
      state: state({
        snapshot: {
          ...state().snapshot!,
          skills: [
            skill({ name: 'same', sourceTier: 'workspace', description: '工作区那份' }),
            skill({ name: 'same', sourceTier: 'builtin', description: '内置那份' }),
          ],
        },
      }),
    });
    expect(html).toContain('覆盖下级');
    expect(html).toContain('已被上级覆盖');
  });

  /**
   * 回归（P1-7）：`[刷新]` 必须是实盘重扫。
   *
   * 只调 `readSkills()` 会一直返回缓存里的旧目录，用户新放进来的技能永远不出现；
   * 桥没有 `rescanSkills` 时才允许降级到普通读取。
   */
  it('刷新按钮接的是 rescanSkills，而不是缓存读取', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./AgentSkillsCard.tsx', import.meta.url)),
      'utf8',
    );
    expect(source).toContain('companion.rescanSkills ?? companion.readSkills');
    // 刷新走 rescan=true，切换技能时才走普通读取。
    expect(source).toContain('await readCatalog(true, current)');
  });

  it('重扫结果里的新增条目与同名跨层覆盖标签都按完整目录渲染', () => {
    // 实盘重扫返回的是**完整**多层级目录：新加的工作区同名技能与内置那一份同时在场。
    const html = render({
      state: state({
        snapshot: {
          ...state().snapshot!,
          skills: [
            skill({
              name: 'same',
              sourceTier: 'workspace',
              description: '工作区新加的那份',
            }),
            skill({ name: 'same', sourceTier: 'builtin', description: '内置那份' }),
            skill({ name: 'brand-new', sourceTier: 'workspace', description: '刚加的技能' }),
          ],
        },
      }),
    });
    expect(html).toContain('data-testid="skill-row-workspace-brand-new"');
    expect(html).toContain('刚加的技能');
    expect(html).toContain('data-testid="skill-row-workspace-same"');
    expect(html).toContain('data-testid="skill-row-builtin-same"');
    expect(html).toContain('覆盖下级');
    expect(html).toContain('已被上级覆盖');
  });
});

describe('插件页分组', () => {
  const plugin = (id: string): ConsolePlugin => ({
    desiredActive: true,
    owner: { pluginId: id, instanceId: 'default', generation: 1 },
    name: id,
    version: '1.0.0',
    state: 'active',
    origin: 'builtin',
    protected: false,
    permissions: [],
  });

  const snapshot = (plugins: ConsolePlugin[]): ConsoleSnapshot => ({
    version: 1,
    host: {
      version: 1,
      runtime: 'ready',
      installedPlugins: plugins.length,
      activePlugins: plugins.length,
      unreadyPlugins: 0,
      pendingRestartPlugins: 0,
      runningTasks: 0,
      pendingWork: 0,
    },
    plugins,
    contributions: [],
    app: { name: 'AI 桌宠', version: '0.0.0', electron: '45', node: '24', platform: 'win32-x64' },
  });

  it('四个新插件各归其组，不落入「其他」', () => {
    const html = renderToStaticMarkup(
      <PluginsPage
        snapshot={snapshot([
          plugin('pet.agent-tools'),
          plugin('pet.skill-filesystem'),
          plugin('pet.tool-avatar'),
          plugin('pet.model-connection-manual'),
        ])}
        loading={false}
        error={null}
        available
        onRetry={noop}
        onOpenConfig={noop}
        onOpenPermissions={noop}
        pending={new Map()}
        onAction={noop}
      />,
    );
    expect(html).toContain('data-testid="plugin-module-agent"');
    expect(html).toContain('data-testid="plugin-module-gateway"');
    expect(html).not.toContain('data-testid="plugin-module-other"');
    for (const id of [
      'pet.agent-tools',
      'pet.skill-filesystem',
      'pet.tool-avatar',
      'pet.model-connection-manual',
    ]) {
      expect(html).toContain(`data-testid="plugin-toggle-${id}"`);
    }
  });

  it('传入 companion 时技能卡挂在运行统计下方；不传时整块不出现', () => {
    const withSkills = renderToStaticMarkup(
      <PluginsPage
        snapshot={snapshot([plugin('pet.agent-tools')])}
        loading={false}
        error={null}
        available
        onRetry={noop}
        onOpenConfig={noop}
        onOpenPermissions={noop}
        pending={new Map()}
        onAction={noop}
        companion={companion()}
        notify={noop}
      />,
    );
    expect(withSkills).toContain('data-testid="skills-card"');
    expect(withSkills.indexOf('skills-card')).toBeGreaterThan(withSkills.indexOf('plugin-toolbar'));
    expect(withSkills.indexOf('skills-card')).toBeLessThan(
      withSkills.indexOf('plugin-module-agent'),
    );

    const withoutSkills = renderToStaticMarkup(
      <PluginsPage
        snapshot={snapshot([plugin('pet.agent-tools')])}
        loading={false}
        error={null}
        available
        onRetry={noop}
        onOpenConfig={noop}
        onOpenPermissions={noop}
        pending={new Map()}
        onAction={noop}
      />,
    );
    expect(withoutSkills).not.toContain('data-testid="skills-card"');
  });
});
