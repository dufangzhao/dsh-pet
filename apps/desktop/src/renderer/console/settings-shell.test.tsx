import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  SettingsRow,
  SettingsRows,
  SettingsSection,
  SettingsShell,
  type SettingsNavItem,
  type SettingsShellProps,
} from './settings-shell.js';
import { MinimalShell } from './minimal-ui/shell.js';
import { consoleNavItems, resolveConsoleView } from './nav.js';

/**
 * 外壳只该做两件事：把父级给的入口画出来并标出当前项，把插槽放回该放的位置。
 * 这里断言语义（aria-current、label→控件、describedBy、折叠态的来源）与 QA 用的 testid，
 * 不断言像素。原创外壳对外的名字是 settings-shell / settings-sidebar / settings-main / settings-content，
 * data-rail 只有 expanded 与 collapsed 两种。
 */
const items: readonly SettingsNavItem[] = [
  { id: 'persona', label: '人设' },
  { id: 'voice', label: '语音输入' },
  { id: 'extensions', label: '扩展', quiet: true },
  { id: 'about', label: '关于', quiet: true },
];

function shell(over: Partial<SettingsShellProps> = {}): string {
  const props: SettingsShellProps = {
    items,
    selected: 'voice',
    onSelect: () => undefined,
    brand: 'AI 桌宠',
    title: '语音输入',
    children: <p>内容</p>,
    ...over,
  };
  return renderToStaticMarkup(<SettingsShell {...props} />);
}

describe('设置台外壳', () => {
  it('当前入口只有一个 aria-current，选中的是父级给的那个 id', () => {
    const html = shell();
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain('<span class="pb-nav__text">语音输入</span>');
  });

  it('恢复入口排在日常入口之后，没有恢复入口时不出现第二条列表', () => {
    const html = shell();
    expect(html.indexOf('pb-rail__list--quiet')).toBeGreaterThan(html.indexOf('人设'));
    expect(html).toContain('关于');
    expect(shell({ items: items.filter((item) => item.quiet !== true) })).not.toContain('--quiet');
  });

  it('四个对外锚点始终在，插槽各归其位；没给内容时连容器一起不出现', () => {
    const bare = shell();
    for (const id of ['settings-shell', 'settings-sidebar', 'settings-main', 'settings-content']) {
      expect(bare).toContain('data-testid="' + id + '"');
    }
    expect(bare).not.toContain('pb-main__notice');
    expect(bare).not.toContain('pb-main__actions');
    expect(bare).not.toContain('pb-main__header-extra');
    const filled = shell({
      notice: <p>有 1 项等你确认</p>,
      header: <p>应用运行中</p>,
      footer: <p>主题</p>,
      actions: <button type="button">使用向导</button>,
    });
    expect(filled).toContain('有 1 项等你确认');
    expect(filled).toContain('应用运行中');
    expect(filled).toContain('主题');
    expect(filled).toContain('<button type="button">使用向导</button>');
  });

  it('内容区可被程序化聚焦，跳转按钮是按钮而不是锚点', () => {
    const html = shell();
    expect(html).toMatch(/<main class="pb-main"[^>]*tabindex="-1"/);
    expect(html).toContain('<button type="button" class="pb-shell__skip"');
    expect(html).not.toContain('href=');
  });
});

describe('极简外壳分组', () => {
  it('生产导航依次显示智能体、桌面和插件，恢复入口置底', () => {
    const grouped = [...consoleNavItems(), { id: 'plugins', label: '插件', quiet: true }];
    const html = renderToStaticMarkup(
      <MinimalShell
        items={grouped}
        selected="start"
        onSelect={() => undefined}
        brand="AI 桌宠"
        title="Agent 连接"
      >
        <p>内容</p>
      </MinimalShell>,
    );
    for (const label of ['智能体', '桌面', '插件']) {
      expect(html).toContain(`<p class="rail__group-title">${label}</p>`);
    }
    expect(grouped).toContainEqual(
      expect.objectContaining({ id: 'start', label: 'Agent 连接', group: 'main' }),
    );
    expect(grouped).toContainEqual(expect.objectContaining({ id: 'persona', group: 'main' }));
    expect(grouped).toContainEqual(expect.objectContaining({ id: 'pet', group: 'desktop' }));
    expect(grouped).toContainEqual(
      expect.objectContaining({ id: 'model', label: '模型网关', group: 'plugins' }),
    );
    const positions = ['main', 'desktop', 'plugins'].map((group) =>
      html.indexOf(`data-group="${group}"`),
    );
    expect(positions[0]).toBeGreaterThanOrEqual(0);
    expect(positions[0]).toBeLessThan(positions[1] ?? -1);
    expect(positions[1]).toBeLessThan(positions[2] ?? -1);
    // 日常组之后才是恢复入口，且 quiet 列表只有一条。
    expect(html.indexOf('rail__list--quiet')).toBeGreaterThan(positions[2] ?? -1);
    expect(html.match(/rail__list--quiet/g)).toHaveLength(1);
  });

  it('智能体组只剩 Agent 连接、对话、人格三页，工作区权限并入 Agent 连接', () => {
    const items = consoleNavItems();
    const main = items.filter((item) => item.group === 'main');
    expect(main.map((item) => item.id)).toEqual(['start', 'conversation', 'persona']);
    expect(main.map((item) => item.label)).toEqual(['Agent 连接', '对话', '人格']);
    // 独立的工作区与权限页已经撤掉，旧深链也不再单独成页。
    expect(items.some((item) => item.id === 'agent-permissions')).toBe(false);
    expect(resolveConsoleView('agent-permissions')).toBeNull();
    // 恢复入口仍只有插件权限那一栏，Agent 审批不混进恢复区。
    expect(items.some((item) => item.quiet)).toBe(false);
  });

  it('语音拆成输入与输出两页，都在插件组；本地宿主不再有独立入口', () => {
    const items = consoleNavItems();
    const ids = items.map((item) => item.id);
    expect(ids).toContain('asr');
    expect(ids).toContain('tts');
    expect(ids).not.toContain('voice');
    expect(ids).not.toContain('local-host');
    const groupOf = (id: string): string | undefined => items.find((item) => item.id === id)?.group;
    expect(groupOf('asr')).toBe('plugins');
    expect(groupOf('tts')).toBe('plugins');
    // 图标是自绘线性那两枚，不是 emoji 也不是通用格子。
    expect(items.find((item) => item.id === 'asr')?.icon).toBe('microphone');
    expect(items.find((item) => item.id === 'tts')?.icon).toBe('volume');
  });

  it('同名贡献 ID 按插件实例和代际区分，空投影没有 QQ 栏位', () => {
    const owner = { pluginId: 'example.settings', instanceId: 'default', generation: 1 };
    const entry = { owner, id: 'setup', section: 'general', view: 'schema', bubble: true } as const;
    const items = consoleNavItems([
      { ...entry, title: '偏好' },
      { ...entry, owner: { ...owner, instanceId: 'secondary' }, title: '另一实例' },
      { ...entry, owner: { ...owner, generation: 2 }, title: '更新代际' },
    ]).slice(-3);
    expect(items.map((item) => item.group)).toEqual(['plugins', 'plugins', 'plugins']);
    expect(items.map((item) => item.id)).toEqual([
      'plugin:example.settings/default/1/setup',
      'plugin:example.settings/secondary/1/setup',
      'plugin:example.settings/default/2/setup',
    ]);
    for (const item of items) expect(resolveConsoleView(item.id)).toBe(item.id);
    expect(
      consoleNavItems().some((item) => item.id === 'qq' || item.id.startsWith('plugin:')),
    ).toBe(false);
  });

  it('旧深链将 voice 映射到 asr，将 local-host 映射到待解析的 QQ 贡献，habits 落到习惯页', () => {
    expect(resolveConsoleView('voice')).toBe('asr');
    expect(resolveConsoleView('local-host')).toBe('qq');
    expect(resolveConsoleView('asr')).toBe('asr');
    expect(resolveConsoleView('qq')).toBe('qq');
    // 这一栏对外叫「习惯」，内部视图 id 仍是 appearance：旧链接继续命中。
    expect(resolveConsoleView('habits')).toBe('appearance');
    expect(resolveConsoleView('unknown')).toBeNull();
  });

  it('桌面组按「桌宠」在前、「习惯」在后，图标是猫与滑杆', () => {
    const items = consoleNavItems();
    const desktop = items.filter((item) => item.group === 'desktop');
    expect(desktop.map((item) => item.id)).toEqual(['pet', 'appearance']);
    expect(desktop.map((item) => item.label)).toEqual(['桌宠', '习惯']);
    expect(desktop[0]?.icon).toBe('cat');
    expect(desktop[1]?.icon).toBe('sliders');
  });
});

describe('侧栏折叠', () => {
  it('本机记着折叠就折叠，没有记录时展开', () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'pet.console.rail' ? 'collapsed' : null),
      setItem: () => undefined,
    });
    expect(shell()).toContain('data-rail="collapsed"');
    vi.unstubAllGlobals();
    expect(shell()).toContain('data-rail="expanded"');
  });

  it('存储读不到时按展开处理，折叠按钮仍然在', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('受限环境');
      },
      setItem: () => undefined,
    });
    const html = shell();
    vi.unstubAllGlobals();
    expect(html).toContain('data-rail="expanded"');
    expect(html).toContain('aria-label="收起侧栏"');
    expect(html).toContain('aria-expanded="true"');
  });

  it('折叠不改变可访问名称：文字仍在按钮里，图标只是装饰', () => {
    const html = shell();
    expect(html).toContain('title="语音输入"');
    expect(html).toContain('<span class="pb-nav__text">语音输入</span>');
    expect(html).toContain('aria-current="page"');
    expect(html.match(/class="pb-nav__icon"/g)).toHaveLength(items.length);
  });

  it('品牌那一行是自家标记加产品名', () => {
    const html = shell();
    expect(html).toContain('role="img" aria-label="AI 桌宠"');
    expect(html).toContain('<span class="pb-rail__brand-name">AI 桌宠</span>');
  });
});

describe('分节', () => {
  it('标题右边挂的是给出来的真实状态，用的是 kit 的状态牌；标题本身就是这一节的名称', () => {
    const html = renderToStaticMarkup(
      <SettingsSection title="我的桌宠" state={{ text: '在桌面上', tone: 'on' }}>
        <p>预览</p>
      </SettingsSection>,
    );
    expect(html).toContain('class="su-status" data-tone="on"');
    expect(html).toContain('在桌面上');
    const labelledBy = /<section class="pb-sheet" aria-labelledby="([^"]+)">/.exec(html)?.[1];
    const titleId = /<h2 class="pb-sheet__title" id="([^"]+)">/.exec(html)?.[1];
    expect(labelledBy).toBeTruthy();
    expect(titleId).toBe(labelledBy);
  });

  it('没有状态、说明与操作时不画空容器', () => {
    const html = renderToStaticMarkup(
      <SettingsSection title="连接模型">
        <p>卡片</p>
      </SettingsSection>,
    );
    expect(html).not.toContain('pb-status');
    expect(html).not.toContain('pb-sheet__description');
    expect(html).not.toContain('pb-sheet__actions');
    expect(html).toContain('卡片');
  });
});

describe('设置行', () => {
  it('持有控件的行把标签接到控件 id，并把说明与错误串进 aria-describedby', () => {
    const html = renderToStaticMarkup(
      <SettingsRow label="称呼你" description="它这样叫你" error="这个名字太长了。">
        {({ inputId, describedBy, invalid }) => (
          <input
            id={inputId}
            aria-describedby={describedBy}
            aria-invalid={invalid ? true : undefined}
          />
        )}
      </SettingsRow>,
    );

    const forId = /<label class="pb-row__name"[^>]*for="([^"]+)">/.exec(html)?.[1];
    const inputId = /<input id="([^"]+)"/.exec(html)?.[1];
    expect(forId).toBeTruthy();
    expect(forId).toBe(inputId);
    const describedBy = /aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(describedBy).toContain('-description');
    expect(describedBy).toContain('-error');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('role="alert"');
  });

  it('控件组的行用 aria-labelledby 标注名称，不留指向不存在控件的 label', () => {
    const html = renderToStaticMarkup(
      <SettingsRow label="说话风格" labelFor="group">
        {({ labelledBy }) => (
          <div role="radiogroup" aria-labelledby={labelledBy}>
            <input type="radio" name="style" id="quiet" />
            <label htmlFor="quiet">安静</label>
          </div>
        )}
      </SettingsRow>,
    );
    const nameId = /<span class="pb-row__name" id="([^"]+)">说话风格/.exec(html)?.[1];
    expect(nameId).toBeTruthy();
    expect(/aria-labelledby="([^"]+)"/.exec(html)?.[1]).toBe(nameId);
    expect(html).not.toContain('<label class="pb-row__name"');
  });

  it('只展示当前值的行不造指向不存在控件的 label', () => {
    const html = renderToStaticMarkup(
      <SettingsRows>
        <SettingsRow label="回复语言" hint="只影响它的回复">
          简体中文
        </SettingsRow>
      </SettingsRows>,
    );
    expect(html).toContain('class="pb-rows"');
    expect(html).not.toContain('<label');
    expect(html).toContain('简体中文');
    expect(html).toContain('只影响它的回复');
  });

  it('放不下的那一行退成上下两段，不挤掉控件', () => {
    const html = renderToStaticMarkup(
      <SettingsRow label="API Key" wide>
        sk-…
      </SettingsRow>,
    );
    expect(html).toContain('class="pb-row pb-row--stack"');
  });
});
