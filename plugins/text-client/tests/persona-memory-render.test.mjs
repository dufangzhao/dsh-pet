/**
 * 人格/记忆组件的渲染回归（web 侧）。
 *
 * 静态渲染只能证明「说了什么、有没有那个控件、禁没禁用」；
 * 真实点击、焦点与迟到响应必须由浏览器 DOM 探针验证，这里不冒充。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { COMPANION_DEFAULT_NAME, COMPANION_DEFAULT_PERSONA } from '@pet/contracts';

import { PersonaMemory } from '../src/client/persona-memory.tsx';

const noop = () => {};
const defaults = { name: COMPANION_DEFAULT_NAME, persona: COMPANION_DEFAULT_PERSONA };

const profile = (overrides = {}) => ({
  agentId: 'agent-1',
  name: '阿蓝',
  persona: '你是阿蓝。',
  revision: 3,
  management: {
    application: { appliedRevision: 3, error: null },
    launchOverrides: { name: false, persona: false },
  },
  ...overrides,
});

const status = (overrides = {}) => ({
  revision: 7,
  application: { appliedRevision: 7, error: null },
  usage: { count: 2, dataBytes: 120, originBytes: 30 },
  ...overrides,
});

const fact = (overrides = {}) => ({
  key: '常喝的茶',
  value: '乌龙',
  revision: 5,
  updatedAt: 1_700_000_000_000,
  origin: { kind: 'owner-form' },
  ...overrides,
});

const memory = (overrides = {}) => ({
  agentId: 'agent-1',
  facts: [fact()],
  ...status(),
  ...overrides,
});

const transport = {
  readProfile: async () => ({
    ok: false,
    error: { code: 'not-ready', messageKey: 'k', retryable: true },
  }),
  saveProfile: async () => ({
    ok: false,
    error: { code: 'not-ready', messageKey: 'k', retryable: true },
  }),
  readMemory: async () => ({
    ok: false,
    error: { code: 'not-ready', messageKey: 'k', retryable: true },
  }),
  upsertFact: async () => ({
    ok: false,
    error: { code: 'not-ready', messageKey: 'k', retryable: true },
  }),
  forgetFact: async () => ({
    ok: false,
    error: { code: 'not-ready', messageKey: 'k', retryable: true },
  }),
};

const render = (overrides = {}) =>
  renderToStaticMarkup(
    createElement(PersonaMemory, {
      transport,
      live: true,
      agentStatus: 'ready',
      profile: profile(),
      memory: memory(),
      targetKey: 'agent-1',
      onNotice: noop,
      ...overrides,
    }),
  );

const tagOf = (html, testId) => {
  const at = html.indexOf(`data-testid="${testId}"`);
  assert.notEqual(at, -1, `找不到 ${testId}`);
  const start = html.lastIndexOf('<', at);
  const end = html.indexOf('>', at);
  return html.slice(start, end + 1);
};

test('人格区显示名字、正文、保存按钮与生效状态', () => {
  const html = render();
  assert.ok(html.includes('data-testid="profile-name"'));
  assert.ok(html.includes('data-testid="profile-persona"'));
  assert.ok(html.includes('data-testid="profile-save"'));
  assert.ok(html.includes('data-testid="profile-applied"'));
  assert.match(html, /已生效/);
});

test('初次读取人格时显示进度并禁用保存', () => {
  const html = render({ profile: null, loadingProfile: true });
  assert.match(html, /data-testid="profile-applied">正在读取…</);
  assert.match(html, /data-testid="profile-reason">正在读取人格…</);
  assert.doesNotMatch(html, /profile-unsupported/);
  assert.match(tagOf(html, 'profile-save'), /disabled/);
});

test('仅在提供默认人格时显示重置按钮，当前值等于默认值时禁用', () => {
  assert.doesNotMatch(render(), /profile-reset-default/);
  const custom = render({ defaultProfile: defaults });
  assert.match(custom, /data-testid="profile-reset-default"[^>]*>重置为默认</);
  assert.doesNotMatch(tagOf(custom, 'profile-reset-default'), /disabled/);
  assert.match(
    tagOf(
      render({ defaultProfile: defaults, profile: profile(defaults) }),
      'profile-reset-default',
    ),
    /disabled/,
  );
});

test('记忆区列出每一行的键、值与来源，并显示上限计数', () => {
  const html = render();
  assert.ok(html.includes('data-testid="memory-row"'));
  assert.match(html, /常喝的茶/);
  assert.match(html, /乌龙/);
  assert.match(html, /手动设置/);
  assert.match(html, /修订 5/);
  // 只展示 count/32 与 dataBytes/8192，不暴露 originBytes 这个内部预算。
  assert.match(html, /2\/32/);
  assert.match(html, /120\/8192/);
  assert.ok(!html.includes('originBytes'));
});

test('metadata 缺失时只说这一项暂不可编辑，并禁用对应按钮', () => {
  const html = render({ profile: profile({ management: undefined }) });
  assert.ok(html.includes('data-testid="profile-unsupported"'));
  assert.match(html, /服务暂未提供可编辑的人格/);
  assert.match(tagOf(html, 'profile-save'), /disabled/);
  // 记忆那一边不受影响。
  assert.ok(!html.includes('data-testid="memory-unsupported"'));
});

test('记忆 metadata 缺失只禁记忆，人格照旧可保存', () => {
  const html = render({ memory: null });
  assert.ok(html.includes('data-testid="memory-unsupported"'));
  assert.ok(!html.includes('data-testid="profile-unsupported"'));
  assert.ok(!tagOf(html, 'profile-save').includes('disabled'));
});

test('未连接时整块只读，按钮禁用并说明原因', () => {
  const html = render({ live: false });
  assert.match(html, /当前未连接服务/);
  assert.match(tagOf(html, 'profile-save'), /disabled/);
  assert.match(tagOf(html, 'memory-save'), /disabled/);
});

test('agent 正忙是独立的操作条件：metadata 在也不能写', () => {
  const html = render({ agentStatus: 'busy' });
  assert.match(tagOf(html, 'profile-save'), /disabled/);
  assert.match(html, /正在回复/);
});

test('部署参数覆盖时提示下次启动可能被覆盖，不暗改部署', () => {
  const html = render({
    profile: profile({
      management: {
        application: { appliedRevision: 3, error: null },
        launchOverrides: { name: true, persona: false },
      },
    }),
  });
  assert.ok(html.includes('data-testid="launch-overrides"'));
  assert.match(html, /下次启动可能被覆盖/);
  assert.match(html, /启动参数正在覆盖名字/);
});

test('旧数据来源显示为未知，不猜成「你在这里添加」', () => {
  const html = render({
    memory: memory({ facts: [fact({ origin: { kind: 'legacy-unknown' } })] }),
  });
  assert.match(html, /来源未知（旧数据）/);
  assert.ok(!html.includes('你在这里添加'));
});

test('保存成功但未生效时如实说「已保存，尚未生效」', () => {
  const html = render({
    profile: profile({
      management: {
        application: { appliedRevision: null, error: null },
        launchOverrides: { name: false, persona: false },
      },
    }),
  });
  assert.match(html, /已保存，尚未生效/);
  assert.ok(!html.includes('已生效'));
});

test('记忆应用失败单独一行，不谎称已生效', () => {
  const html = render({
    memory: memory({
      application: {
        appliedRevision: null,
        error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
      },
    }),
  });
  assert.ok(html.includes('data-testid="memory-apply-error"'));
});

test('空记忆时说明还没有记下任何事，不给一个假的行', () => {
  const html = render({ memory: memory({ facts: [] }) });
  assert.match(html, /还没有记下任何事/);
  assert.ok(!html.includes('data-testid="memory-row"'));
});

test('忘记入口按行存在，且不是整块一个总按钮', () => {
  const html = render({
    memory: memory({ facts: [fact(), fact({ key: '常看的书', value: '庄子' })] }),
  });
  assert.ok(html.includes('data-testid="memory-forget-常喝的茶"'));
  assert.ok(html.includes('data-testid="memory-forget-常看的书"'));
});

test('忘记确认是行内一组，不假装是模态对话框', () => {
  // 静态渲染无法打开确认框，这里只守住「没有 aria-modal 的假模态」这条：
  // 组件源码里那一段用 role=group + aria-label，不用 alertdialog/aria-modal。
  const source = readFileSync(new URL('../src/client/persona-memory.tsx', import.meta.url), 'utf8');
  assert.ok(!source.includes('aria-modal'));
  assert.ok(!source.includes('role="alertdialog"'));
  assert.ok(source.includes('role="group"'));
});

test('没有 metadata 时两端都说明各自的事实，不说版本过旧', () => {
  const html = render({ profile: null, memory: null });
  assert.ok(html.includes('data-testid="profile-unsupported"'));
  assert.ok(html.includes('data-testid="memory-unsupported"'));
  assert.ok(!html.includes('版本过旧'));
  assert.ok(!html.includes('旧版本'));
});

test('同一 scope 下多条不同 key 的事实各自成行，不互相顶掉', () => {
  const html = render({
    memory: memory({
      facts: [
        fact({ key: '茶', value: '乌龙', audience: { kind: 'owner-private' } }),
        fact({ key: '咖啡', value: '浅烘', audience: { kind: 'owner-private' } }),
      ],
    }),
  });
  // 两行都在：React key 必须含 fact.key，不能只按 scope。
  assert.equal(html.match(/data-testid="memory-row"/g)?.length, 2);
  assert.match(html, /乌龙/);
  assert.match(html, /浅烘/);
  // 每行有自己的修改/忘记入口，操作不会串到另一行。
  assert.ok(html.includes('data-testid="memory-edit-茶"'));
  assert.ok(html.includes('data-testid="memory-edit-咖啡"'));
  assert.ok(html.includes('data-testid="memory-forget-茶"'));
  assert.ok(html.includes('data-testid="memory-forget-咖啡"'));
});

test('同 key 不同 scope 仍是两行，且各自带自己的 scope', () => {
  const html = render({
    memory: memory({
      facts: [
        fact({ key: '共享', value: '私有值', audience: { kind: 'owner-private' } }),
        fact({ key: '共享', value: '公开值', audience: { kind: 'public' } }),
      ],
    }),
  });
  assert.equal(html.match(/data-testid="memory-row"/g)?.length, 2);
  assert.match(html, /私有值/);
  assert.match(html, /公开值/);
});

/* ------------------------------- 桌面设置页的标题收起（hideProfileHeader） */

test('默认仍显示人格标题与生效状态：独立使用时这一块要自己交代', () => {
  const html = render();
  assert.match(html, /<h3 class="tc-persona-memory__title">人格<\/h3>/);
  assert.match(html, /data-testid="profile-applied">已生效（修订 3）/);
});

test('hideProfileHeader 收起标题行，也不再重复生效修订号', () => {
  const html = render({ hideProfileHeader: true });
  assert.doesNotMatch(html, /tc-persona-memory__head[^]*?人格<\/h3>/);
  assert.ok(!html.includes('data-testid="profile-applied"'));
  assert.ok(!html.includes('已生效（修订 3）'));
  // 记忆那一侧的标题与用量照旧：收起的只是人格这一行。
  assert.match(html, /当前记忆/);
  assert.ok(html.includes('data-testid="memory-usage"'));
  // 字段与动作一个都不少。
  assert.ok(html.includes('data-testid="profile-name"'));
  assert.ok(html.includes('data-testid="profile-save"'));
});

test('hideProfileHeader 仍如实提示应用失败，不把错误一起藏掉', () => {
  const html = render({
    hideProfileHeader: true,
    profile: profile({
      management: {
        application: {
          appliedRevision: null,
          error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
        },
        launchOverrides: { name: false, persona: false },
      },
    }),
  });
  assert.ok(html.includes('data-testid="profile-apply-error"'));
  assert.match(html, /尚未生效/);
  // 收起后没有任何一处还在假装「已生效」。
  assert.ok(!html.includes('已生效'));
});

/* ------------------------------ 可见范围：分段单选，不是原生下拉 */

test('可见范围是两段式单选，默认「仅自己可见」', () => {
  const html = render();
  assert.ok(!html.includes('memory-add-scope'), '原生 select 必须已经拿掉');
  assert.ok(!html.includes('<select'));
  assert.match(tagOf(html, 'memory-audience'), /role="radiogroup"/);
  assert.match(tagOf(html, 'memory-audience'), /aria-labelledby="[^"]+"/);
  assert.match(html, /data-testid="memory-audience-private"[^>]*checked/);
  assert.match(html, /data-testid="memory-audience-public"/);
  assert.doesNotMatch(tagOf(html, 'memory-audience-public'), /checked/);
  assert.match(html, /仅自己可见/);
  assert.match(html, /公开可见/);
  // 文案不再出现旧下拉里的长解释。
  assert.ok(!html.includes('只有我'));
  assert.ok(!html.includes('公开（获准的对话可见）'));
});

test('分段单选的两个值分别是 owner-private 与 public-authorized', () => {
  const html = render();
  assert.match(tagOf(html, 'memory-audience-private'), /value="owner-private"/);
  assert.match(tagOf(html, 'memory-audience-public'), /value="public-authorized"/);
  // 两个单选同一组，浏览器才会互斥。
  const name = /name="([^"]+)"/.exec(tagOf(html, 'memory-audience-private'))?.[1];
  assert.ok(name);
  assert.match(tagOf(html, 'memory-audience-public'), new RegExp(`name="${name}"`));
});

test('可见范围下面那句提示跟着当前选择走', () => {
  assert.match(render(), /data-testid="memory-audience-hint">只在你的私人对话里使用</);
});

test('只读时两段单选都禁用，但仍然把选择说清楚', () => {
  const html = render({ live: false });
  assert.match(tagOf(html, 'memory-audience-private'), /disabled/);
  assert.match(tagOf(html, 'memory-audience-public'), /disabled/);
  assert.match(html, /data-testid="memory-audience-hint"/);
});

test('空记忆的空态把「之后会一直记住」说完整', () => {
  const html = render({ memory: memory({ facts: [] }) });
  assert.match(html, /还没有记下任何事。/);
  assert.match(html, /添加长期记忆后，Agent 会在后续对话中始终记住。/);
});
