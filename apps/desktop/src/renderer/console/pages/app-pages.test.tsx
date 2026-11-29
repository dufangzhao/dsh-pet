import type {
  AvatarPackDescriptor,
  AvatarPackManifest,
  DesktopCompanionState,
  DesktopPresentationSnapshot,
} from '@pet/contracts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { AppearancePage } from './appearance.js';
import { ConversationPage } from './conversation.js';
import { ModelPage } from './model.js';
import { PersonaPage } from './persona.js';
import { PetPage } from './pet.js';
import { QQPage } from './qq.js';
import { StartPage } from './start.js';
import { AsrPage } from './voice-settings.js';
import { TtsPage } from './tts-settings.js';
import type { AvatarView } from '../../shared/use-avatars.js';
import type { CompanionView } from '../../shared/use-companion.js';
import type { VoiceController } from '@pet/text-client/voice-input-ui';
import { emptyVoiceState } from '@pet/text-client/voice-input-ui';
import type { LocalPresentationView } from '../../shared/use-local-presentation.js';
import { endpointBaseline, endpointMoved, rebaseOnConnect } from '../../shared/companion-state.js';
import { initialDesktopCompanionState } from '../test-state.js';

/**
 * 只断言用户看得到的话与按钮状态。这一批守的是四句不许说谎：
 * 没连上不等于已连接；断线时任务状态未知；人格只读不写；
 * 本机呈现的开关改的是这台机器，不是服务里的助手。
 */
const noop = (): void => undefined;

/** 语音 owner 的静态替身：只有视图，没有设备。 */
function voice(over: Partial<VoiceController> = {}): VoiceController {
  return {
    state: emptyVoiceState,
    view: null,
    mode: 'send',
    hint: '最多录 20 秒，到时自动结束并发送。',
    rules: { ok: false, reason: '当前未连接服务。' },
    level: 0,
    reload: noop,
    recover: noop,
    start: noop,
    finish: noop,
    cancel: noop,
    send: noop,
    edit: noop,
    ...over,
  };
}

const snapshot = (over: Partial<DesktopCompanionState> = {}): DesktopCompanionState => ({
  ...initialDesktopCompanionState(),
  source: 'ready',
  ...over,
});

function companion(over: Partial<CompanionView> = {}): CompanionView {
  return {
    available: true,
    state: snapshot(),
    loading: false,
    readError: null,
    notice: null,
    refresh: noop,
    connect: async () => ({
      outcome: 'accepted',
      error: null,
      configRevision: null,
      endpoint: null,
    }),
    start: async () => ({ outcome: 'accepted', error: null }),
    reconnect: async () => ({ outcome: 'accepted', error: null }),
    disconnect: async () => ({ outcome: 'accepted', error: null }),
    send: async () => ({ outcome: 'accepted', error: null }),
    stopTask: async () => ({ outcome: 'accepted', error: null }),
    stopForeground: async () => ({ outcome: 'accepted', error: null }),
    openWeb: async () => ({ outcome: 'accepted', error: null }),
    readProfile: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    readMemory: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    saveProfile: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    upsertFact: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    forgetFact: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    readTask: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    saveArtifact: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    saveMaterial: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    readMagpieCatalog: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    saveModel: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    testModel: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    completeAgentSetup: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    completeLocalVoiceSetup: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    readVoice: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    saveVoiceSettings: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    saveAsrProvider: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    readAsrCatalog: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    readSpeech: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    saveTtsProvider: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    readTtsCatalog: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    setVoiceEnabled: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    setSpeechEnabled: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    testAsrConnection: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    testTtsConnection: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    onVoiceChanged: () => noop,
    onSpeechChanged: () => noop,
    clearNotice: noop,
    ...over,
  };
}

const preferences = {
  figure: 'minimal',
  palette: 'morning',
  size: 'normal',
  visible: true,
  alwaysOnTop: true,
  draggable: true,
  reducedMotion: false,
  bubbleFontSize: 100,
  bubbleSpeed: 100,
  glow: 0,
  hover: ['chat'],
  doubleClickTyping: true,
  statusBubble: true,
  saidBubble: true,
  hideInFullscreen: false,
  rememberPosition: true,
  lockFps: false,
  frameRate: '60',
  soundEnabled: true,
  soundMove: true,
  soundTouch: true,
  soundFace: true,
  soundSnore: true,
  soundUi: true,
  speechEnabled: true,
  speechProvider: null,
  speechVoice: null,
  speechRate: 0,
  speechVolume: 85,
} as unknown as DesktopPresentationSnapshot['preferences'];

function presentation(over: Partial<LocalPresentationView> = {}): LocalPresentationView {
  return {
    available: true,
    snapshot: {
      version: 1,
      revision: 3,
      preferences,
      desktop: { available: true, shown: true },
      error: null,
    },
    loading: false,
    error: null,
    notice: null,
    saving: false,
    save: async () => true,
    refresh: noop,
    ...over,
  };
}

function tag(html: string, testId: string): string {
  const match = new RegExp('<[a-z]+[^>]*data-testid="' + testId + '"[^>]*>').exec(html);
  expect(match, '找不到 data-testid=' + testId).not.toBeNull();
  return match?.[0] ?? '';
}

describe('Agent 连接页', () => {
  it('没有连接通道时说明原因，不展示连接动作或手动表单', () => {
    const html = renderToStaticMarkup(
      <StartPage
        companion={companion({ available: false, state: null })}
        presentation={presentation()}
        voice={voice()}
        notify={noop}
      />,
    );
    expect(html).toContain('当前无法从设置连接 Agent。');
    expect(html).not.toContain('data-testid="start-connect-form"');
    expect(html).not.toContain('data-testid="start-ask-token"');
  });

  it('首次连接只展示手动入口，明确目标是已启动的 Agent', () => {
    const html = renderToStaticMarkup(
      <StartPage
        companion={companion({ state: snapshot({ mode: 'remote' }) })}
        presentation={presentation()}
        voice={voice()}
        notify={noop}
      />,
    );
    expect(html).toContain('未连接');
    expect(html).toContain('可手动连接一个已启动的 Agent。');
    expect(html).toContain('手动连接 Agent');
    expect(tag(html, 'start-ask-token')).toContain('aria-expanded="false"');
    expect(tag(html, 'start-ask-token')).not.toContain('disabled');
    expect(html).not.toContain('data-testid="start-connect-form"');
    expect(html).not.toContain('data-testid="start-address"');
    expect(html).not.toContain('data-testid="start-token"');
    expect(html).not.toContain('data-testid="start-reconnect"');
  });

  it('只保留连接服务：模型、QQ、本机接入、语音与桌宠都不在这一页', () => {
    const html = renderToStaticMarkup(
      <StartPage
        companion={companion({ state: snapshot({ mode: 'remote' }) })}
        presentation={presentation()}
        voice={voice()}
        notify={noop}
      />,
    );
    for (const testId of [
      'model-connection-card',
      'qq-card',
      'voice-card',
      'local-host-section',
      'start-pet-card',
      'start-pet',
    ]) {
      expect(html, testId).not.toContain(`data-testid="${testId}"`);
    }
    expect(html).toContain('data-testid="start-ask-token"');
  });

  it('已连接：显示服务里的名字、模式与人格修订，不拿本地名字冒充', () => {
    const state = snapshot({
      mode: 'remote',
      phase: 'live',
      connectionId: 'c1',
      confirmedAt: 1_700_000_000_000,
      baseUrl: 'http://127.0.0.1:4120',
      snapshot: {
        protocolVersion: 1,
        epoch: 'e',
        cursor: 3,
        now: 1_700_000_000_000,
        agent: {
          id: 'agent-1',
          name: '阿蓝',
          profileRevision: 7,
          harness: 'cortico',
          mode: 'scripted',
          status: 'ready',
          error: null,
        },
        messages: [],
        tasks: [],
        facts: [],
        plugins: [],
      },
    });
    const html = renderToStaticMarkup(
      <StartPage
        companion={companion({ state })}
        presentation={presentation()}
        voice={voice()}
        notify={noop}
      />,
    );
    expect(html).toContain('阿蓝');
    expect(html).toContain('脚本演示，未调用模型');
    expect(html).toContain('data-testid="start-identity"');
    expect(html).toContain('data-testid="start-disconnect"');
  });

  it('地址草稿的 CAS 用它读入的那一版基线，不是最新的 configRevision', () => {
    // 草稿在 rev4 读入，外部随后改到 rev9：提交必须用 4，否则会静默覆盖别处的改动。
    expect(endpointBaseline(4, 9)).toBe(4);
    expect(endpointMoved(4, 9, false)).toBe(true);
  });

  it('还没起过稿时退回当前版本；一致时不算被改动', () => {
    expect(endpointBaseline(null, 9)).toBe(9);
    expect(endpointMoved(null, 9, false)).toBe(false);
    expect(endpointMoved(9, 9, false)).toBe(false);
  });

  it('一次正常成功后基线跟着写入的版本走，不会误报「别处改过」', () => {
    // 提交时草稿基线是 rev1，Main 写下 rev2 并把它返回：基线必须变成 2。
    // 若误用提交前那次渲染的 state（仍是 rev1），下一次就会误报冲突并 CAS 失败。
    expect(rebaseOnConnect(2, 1)).toBe(2);
    expect(endpointMoved(rebaseOnConnect(2, 1), 2, false)).toBe(false);
  });

  it('自己提交在途时不把中间版本报成「别处改过」', () => {
    // Main 先把 Config 推到 rev2，connect 的 promise 还没回来：
    // 此刻 baseline 仍是 1，落后是我自己造成的，不是外部改动。
    expect(endpointMoved(1, 2, true)).toBe(false);
    // settle 之后基线跟到 2：同一份状态不再提示。
    expect(endpointMoved(rebaseOnConnect(2, 1), 2, false)).toBe(false);
  });

  it('提交在途期间外部又推到 rev3：settle 后仍然识别为改过', () => {
    // 在途时不报（避免假提示），但基线只跟到 committed 的 2，rev3 照样露出来。
    expect(endpointMoved(1, 3, true)).toBe(false);
    expect(endpointMoved(rebaseOnConnect(2, 1), 3, false)).toBe(true);
  });

  it('同期另一处 external 改动仍然被识别出来，不会被吞掉', () => {
    // 我写的是 rev2，但有人已经推到 rev3：基线停在 2，界面必须提示改过。
    const after = rebaseOnConnect(2, 1);
    expect(after).toBe(2);
    expect(endpointMoved(after, 3, false)).toBe(true);
  });

  it('没有返回版本时不猜 +1，保持原基线', () => {
    expect(rebaseOnConnect(null, 1)).toBe(1);
    expect(rebaseOnConnect(null, null)).toBe(null);
  });

  it('已保存的地址可直接查看，手动连接表单保持收起', () => {
    const html = renderToStaticMarkup(
      <StartPage
        companion={companion({
          state: snapshot({ mode: 'remote', baseUrl: 'http://127.0.0.1:4120' }),
        })}
        presentation={presentation()}
        voice={voice()}
        notify={noop}
      />,
    );
    expect(html).toContain('已保存 Agent 地址 http://127.0.0.1:4120。');
    expect(tag(html, 'start-ask-token')).toContain('aria-expanded="false"');
    expect(html).not.toContain('data-testid="start-address"');
    expect(html).not.toContain('data-testid="start-token"');
  });

  it('在线时也能提交换目标：按钮可点，措辞说的是「更新」', () => {
    const html = renderToStaticMarkup(
      <StartPage
        companion={companion({
          state: snapshot({ mode: 'remote', phase: 'live', connectionId: 'c1' }),
        })}
        presentation={presentation()}
        voice={voice()}
        notify={noop}
      />,
    );
    // 这是换地址/换令牌的实际入口：不能因为已经在线就被禁掉。
    expect(tag(html, 'start-ask-token')).not.toContain('disabled');
    expect(html).toContain('更换 Agent 或管理令牌');
  });

  it('断线后有当前会话时优先提供免填令牌的重新连接', () => {
    const html = renderToStaticMarkup(
      <StartPage
        companion={companion({
          state: snapshot({ mode: 'remote', phase: 'offline', connectionId: 'c1' }),
        })}
        presentation={presentation()}
        voice={voice()}
        notify={noop}
      />,
    );
    expect(tag(html, 'start-reconnect')).not.toContain('disabled');
    expect(tag(html, 'start-ask-token')).not.toContain('disabled');
    expect(html).toContain('手动重新连接');
    expect(html).not.toContain('data-testid="start-token"');
  });

  it('管理令牌被拒绝后引导核对，只保留手动重新连接', () => {
    const state = snapshot({
      mode: 'remote',
      phase: 'offline',
      connectionId: 'c1',
      error: { code: 'auth-failed', messageKey: 'errors.auth-failed', retryable: false },
    });
    const html = renderToStaticMarkup(
      <StartPage
        companion={companion({ state })}
        presentation={presentation()}
        voice={voice()}
        notify={noop}
      />,
    );
    expect(html).toContain('Agent 拒绝了管理令牌，请核对后重试。');
    expect(tag(html, 'start-ask-token')).not.toContain('disabled');
    expect(html).not.toContain('data-testid="start-reconnect"');
  });

  it('过渡相位禁用：connecting 与 retiring 都不给第二次提交', () => {
    for (const phase of ['connecting', 'retiring'] as const) {
      const html = renderToStaticMarkup(
        <StartPage
          companion={companion({ state: snapshot({ mode: 'remote', phase, connectionId: 'c1' }) })}
          presentation={presentation()}
          voice={voice()}
          notify={noop}
        />,
      );
      expect(tag(html, 'start-ask-token'), phase).toContain('disabled');
    }
  });

  it('源停用或不可用时禁用，与相位无关', () => {
    for (const source of ['disabled', 'unavailable'] as const) {
      const html = renderToStaticMarkup(
        <StartPage
          companion={companion({
            state: snapshot({ source, mode: 'remote', phase: 'live', connectionId: 'c1' }),
          })}
          presentation={presentation()}
          voice={voice()}
          notify={noop}
        />,
      );
      expect(tag(html, 'start-ask-token'), source).toContain('disabled');
    }
  });

  it('源被停用：不给连接按钮，指向插件页恢复', () => {
    const html = renderToStaticMarkup(
      <StartPage
        companion={companion({ state: snapshot({ source: 'disabled', mode: 'remote' }) })}
        presentation={presentation()}
        voice={voice()}
        notify={noop}
      />,
    );
    expect(html).toContain('连接组件已停用');
    expect(tag(html, 'start-ask-token')).toContain('disabled');
  });
});

describe('独立设置页', () => {
  it('模型网关页在未连接 Agent 时提示入口', () => {
    const html = renderToStaticMarkup(<ModelPage companion={companion()} />);
    expect(html).toContain('data-testid="model-connection-card"');
    expect(html).toContain('连接 Agent 后可读取模型网关配置。');
    expect(html).not.toContain('data-testid="model-open"');
  });

  it('模型网关展示 Magpie 地址、模型和免 Key 鉴权，断线时标明信息来源', () => {
    const binding = { connectorId: 'magpie', configRevision: 4, credentialVersion: 'local' };
    const state = snapshot({
      phase: 'offline',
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
        model: {
          profileRevision: 1,
          desired: { mode: 'model', connectorId: 'magpie' },
          applied: binding,
          enabled: true,
          connectors: [
            {
              id: 'magpie',
              label: 'Magpie',
              synthetic: false,
              configRevision: 4,
              settings: {
                baseUrl: 'http://127.0.0.1:4000/v1',
                model: 'chat',
                authMode: 'local-client-id',
              },
              model: 'chat',
              credential: {
                required: false,
                available: true,
                source: 'local-client-id',
                version: 'local',
                writable: false,
              },
            },
          ],
          check: {
            state: 'verified',
            commandId: null,
            binding,
            startedAt: null,
            checkedAt: 1,
            elapsedMs: 1,
            evidence: 'network',
            error: null,
          },
          error: null,
        },
      },
    });
    const html = renderToStaticMarkup(<ModelPage companion={companion({ state })} />);
    expect(html).toContain('以下是上次读取的配置。');
    expect(html).toContain('http://127.0.0.1:4000/v1');
    expect(html).toContain('>chat</span>');
    expect(html).toContain('本机标识（免 Key）');
    expect(html).not.toContain('模型回复 · Magpie');
  });

  it('QQ 页渲染服务端 QQ 状态', () => {
    const state = snapshot({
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
          mode: 'scripted',
          status: 'ready',
          error: null,
        },
        messages: [],
        tasks: [],
        facts: [],
        plugins: [],
        qq: {
          version: 1,
          sources: [
            {
              protocol: 'official',
              sourcePluginId: 'pet.qq-official',
              desiredEnabled: true,
              source: 'ready',
              phase: 'ready',
              account: {
                protocol: 'official',
                sourcePluginId: 'pet.qq-official',
                instanceId: 'default',
                accountId: 'app-1',
              },
              cleanup: 'settled',
              error: null,
            },
          ],
        },
      },
    });
    const html = renderToStaticMarkup(<QQPage companion={companion({ state })} bridge={null} />);
    expect(html).toContain('data-testid="qq-card"');
    expect(html).toContain('官方 QQ');
    expect(html).toContain('已连接');
  });

  it('QQ 页一页两段：服务端 QQ 与本机 QQ 接入各一张卡', () => {
    const html = renderToStaticMarkup(
      <QQPage
        companion={companion({
          state: snapshot({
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
                mode: 'scripted',
                status: 'ready',
                error: null,
              },
              messages: [],
              tasks: [],
              facts: [],
              plugins: [],
              qq: { version: 1, sources: [] },
            },
          }),
        })}
        bridge={null}
      />,
    );
    expect(html).toContain('data-testid="qq-card"');
    expect(html).toContain('data-testid="local-host-section"');
    expect(html).toContain('data-testid="local-host-card"');
    // 第一行说清它是什么，其余全是事实。
    expect(html).toContain('支持 SnowLuma / NapCat（OneBot v11）和官方 QQ 机器人。');
    expect(html).toContain('data-testid="local-host-phase"');
    expect(html).toContain('未运行');
  });

  it('语音输入页：网关依赖 + 转写卡，网关地址来自 provider', () => {
    const html = renderToStaticMarkup(
      <AsrPage companion={companion()} voice={voice()} notify={noop} onOpenModel={noop} />,
    );
    expect(html).toContain('data-testid="gateway-note"');
    expect(html).toContain('data-testid="gateway-base-url"');
    expect(html).toContain('data-testid="gateway-state"');
    expect(html).toContain('data-testid="gateway-open-model"');
    expect(html).toContain('data-testid="voice-card"');
    expect(html).toContain('data-testid="voice-summary"');
    // 没读到提供者时不编地址。
    expect(html).toContain('还没有配置');
  });

  it('语音输出页：网关依赖 + 语音输出卡', () => {
    const html = renderToStaticMarkup(
      <TtsPage
        companion={companion()}
        presentation={presentation()}
        onOpenModel={noop}
        onOpenPlugins={noop}
      />,
    );
    expect(html).toContain('data-testid="gateway-note"');
    expect(html).toContain('data-testid="gateway-open-model"');
    expect(html).toContain('id="shared-speech-settings"');
  });

  it('桌宠页渲染预览与显示开关', () => {
    const html = renderToStaticMarkup(
      <PetPage companion={companion()} presentation={presentation()} notify={noop} />,
    );
    expect(html).toContain('data-testid="start-pet-card"');
    expect(html).toContain('data-testid="start-pet"');
    expect(html).toContain('data-testid="pet-hide"');
  });
});

describe('对话页', () => {
  it('还没连上：说清去哪里连，不给一个能发出去的输入框', () => {
    const html = renderToStaticMarkup(
      <ConversationPage companion={companion()} voice={voice()} notify={noop} onGoToStart={noop} />,
    );
    expect(html).toContain('还没有连上服务');
    expect(html).toContain('data-testid="conversation-go-start"');
    expect(tag(html, 'conversation-send')).toContain('disabled');
  });

  it('有消息：显示服务正文与时间；断线时停止与发送都按不动', () => {
    const state = snapshot({
      phase: 'offline',
      connectionId: 'c1',
      confirmedAt: 1_700_000_000_000,
      snapshot: {
        protocolVersion: 1,
        epoch: 'e',
        cursor: 9,
        now: 1_700_000_000_000,
        agent: {
          id: 'agent-1',
          name: '阿蓝',
          profileRevision: 1,
          harness: 'cortico',
          mode: 'scripted',
          status: 'ready',
          error: null,
        },
        messages: [
          {
            id: 'm1',
            role: 'user',
            text: '现在几点',
            createdAt: 1_700_000_000_000,
            inputId: 'i1',
            taskId: null,
          },
          {
            id: 'm2',
            role: 'assistant',
            text: '十点整。',
            createdAt: 1_700_000_001_000,
            inputId: null,
            taskId: null,
          },
        ],
        tasks: [
          {
            id: 't1',
            executionId: 'x',
            title: '整理文件',
            status: 'running',
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_000_000,
            exitCode: null,
            stdout: '',
            stderr: '',
            logsTruncated: false,
            artifacts: [],
            error: null,
          },
        ],
        facts: [],
        plugins: [],
      },
    });
    const html = renderToStaticMarkup(
      <ConversationPage
        companion={companion({ state })}
        voice={voice()}
        notify={noop}
        onGoToStart={noop}
      />,
    );
    expect(html).toContain('现在几点');
    expect(html).toContain('十点整。');
    expect(html).toContain('data-testid="conversation-reconnect"');
    // 断线时任务显示「未知（上次：运行中）」，不假装它还在跑。
    expect(html).toContain('状态未知（上次：运行中）');
    expect(tag(html, 'conversation-send')).toContain('disabled');
  });

  it('有待确认的发送：只说可能已送达，不复制用户那句话', () => {
    const state = snapshot({
      phase: 'live',
      connectionId: 'c1',
      pending: [{ commandId: 'cmd-1', kind: 'message', taskId: null, status: 'uncertain' }],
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
          mode: 'scripted',
          status: 'ready',
          error: null,
        },
        messages: [],
        tasks: [],
        facts: [],
        plugins: [],
      },
    });
    const html = renderToStaticMarkup(
      <ConversationPage
        companion={companion({ state })}
        voice={voice()}
        notify={noop}
        onGoToStart={noop}
      />,
    );
    expect(html).toContain('上一条消息结果未知');
    expect(html).toContain('重试会复用同一次提交');
  });
});

/**
 * 对话记录里的自定义标签：只认标准词表会把第三方包的专有别名留在记录里。
 * 这里守的是"已安装形象的词表一起参与剥离"，以及不能误伤正文里的真括号。
 */
describe('对话页按已安装形象词表剥离自定义标签', () => {
  /** 第三方形象包：动作与表情各有一个标准词表里没有的别名。 */
  function customPack(): AvatarPackDescriptor {
    const manifest = JSON.parse(
      readFileSync(
        fileURLToPath(new URL('../../../../assets/avatars/dafeiyu/avatar.json', import.meta.url)),
        'utf8',
      ),
    ) as AvatarPackManifest;
    return {
      origin: 'user',
      manifest: {
        ...manifest,
        id: 'my-fish',
        vocab: {
          actions: { ...manifest.vocab.actions, jump: ['计个拍'] },
          expressions: { ...manifest.vocab.expressions, happy: ['鱼鱼乐'] },
        },
      },
      assetUrls: {},
      previewUrl: null,
    };
  }

  function avatars(packs: readonly AvatarPackDescriptor[]): AvatarView {
    return {
      available: true,
      catalog: { version: 1, packs, userDirectory: 'C:/users/me/avatars', issues: [] },
      packs,
      loading: false,
      busy: false,
      error: null,
      resolve: (id) => packs.find((pack) => pack.manifest.id === id) ?? null,
      importFolder: async () => true,
      importZip: async () => true,
      remove: async () => true,
      openFolder: async () => true,
      refresh: noop,
    };
  }

  function withReplies(texts: readonly string[]): DesktopCompanionState {
    return snapshot({
      phase: 'live',
      connectionId: 'c1',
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
          mode: 'scripted',
          status: 'ready',
          error: null,
        },
        messages: texts.map((text, index) => ({
          id: `m${index}`,
          role: 'assistant' as const,
          text,
          createdAt: 1_700_000_000_000 + index,
          inputId: null,
          taskId: null,
        })),
        tasks: [],
        facts: [],
        plugins: [],
      },
    });
  }

  it('自定义包别名与标准标签一起剥掉，历史回复切换形象后依然干净', () => {
    const html = renderToStaticMarkup(
      <ConversationPage
        companion={companion({
          state: withReplies(['【计个拍】你好<鱼鱼乐>', '【挥手】再见<开心>']),
        })}
        voice={voice()}
        notify={noop}
        onGoToStart={noop}
        avatars={avatars([customPack()])}
      />,
    );
    expect(html).toContain('你好');
    expect(html).toContain('再见');
    expect(html).not.toContain('计个拍');
    expect(html).not.toContain('鱼鱼乐');
    expect(html).not.toContain('【挥手】');
    expect(html).not.toContain('<开心>');
  });

  it('正文里的真方括号原样保留：不是词表里的标签就不动', () => {
    const html = renderToStaticMarkup(
      <ConversationPage
        companion={companion({ state: withReplies(['【注意】Check Promise<happy>']) })}
        voice={voice()}
        notify={noop}
        onGoToStart={noop}
        avatars={avatars([customPack()])}
      />,
    );
    expect(html).toContain('【注意】Check Promise&lt;happy&gt;');
  });

  it('没有形象目录时退回标准词表，标准标签照样剥掉', () => {
    const html = renderToStaticMarkup(
      <ConversationPage
        companion={companion({ state: withReplies(['【挥手】你好<开心>']) })}
        voice={voice()}
        notify={noop}
        onGoToStart={noop}
      />,
    );
    expect(html).toContain('你好');
    expect(html).not.toContain('【挥手】');
  });
});

describe('人格页', () => {
  it('人格可编辑：有名字与正文输入、有保存按钮', () => {
    const html = renderToStaticMarkup(<PersonaPage companion={companion()} notify={noop} />);
    expect(html).toContain('data-testid="profile-name"');
    expect(html).toContain('data-testid="profile-persona"');
    expect(html).toContain('data-testid="profile-save"');
  });

  it('metadata 缺失时只说这一项暂不可编辑，不声称服务版本过旧', () => {
    // 快照里没有 memory、profile 也还没读到：两块各自报自己的事实。
    const html = renderToStaticMarkup(<PersonaPage companion={companion()} notify={noop} />);
    expect(html).toContain('data-testid="profile-unsupported"');
    expect(html).toContain('data-testid="memory-unsupported"');
    expect(html).toContain('服务暂未提供可编辑的人格');
    // 不把缺失说成「版本过旧」——新服务来源不可用也会缺字段。
    expect(html).not.toContain('版本过旧');
    expect(html).not.toContain('旧版本');
  });

  it('未连接时整块只读并说明原因，但控件仍在', () => {
    const html = renderToStaticMarkup(
      <PersonaPage
        companion={companion({ state: snapshot({ phase: 'offline', connectionId: 'c1' }) })}
        notify={noop}
      />,
    );
    expect(html).toContain('当前未连接服务，这里只能看不能改');
    expect(html).toContain('data-testid="profile-name"');
  });

  it('声音不在人格页：语音输出已独立成页', () => {
    const html = renderToStaticMarkup(<PersonaPage companion={companion()} notify={noop} />);
    expect(html).not.toContain('id="shared-speech-settings"');
    expect(html).not.toContain('data-testid="shared-speech-source"');
  });

  it('气泡、外发光与双击这些本机呈现已经搬走，人格页只留人格与记忆', () => {
    const html = renderToStaticMarkup(<PersonaPage companion={companion()} notify={noop} />);
    for (const id of [
      'pref-doubleClickTyping',
      'pref-statusBubble',
      'pref-saidBubble',
      'pref-bubbleFontSize',
      'pref-bubbleSpeed',
      'pref-glow',
    ])
      expect(html).not.toContain(`data-testid="${id}"`);
    expect(html).not.toContain('聊天与气泡');
    expect(html).toContain('data-testid="profile-name"');
  });
});

describe('桌宠页', () => {
  it('预览、形象卡片、帧率与全屏可点击都在这一页', () => {
    const html = renderToStaticMarkup(
      <PetPage companion={companion()} presentation={presentation()} notify={noop} />,
    );
    expect(html).toContain('data-testid="start-pet-card"');
    expect(html).toContain('data-testid="start-pet"');
    expect(html).toContain('data-testid="pet-hide"');
    expect(html).toContain('data-testid="pref-figure-minimal"');
    expect(html).toContain('data-testid="pref-fullscreen-clickable"');
    expect(html).toContain('data-testid="pref-frame-rate-60"');
    expect(html).toContain('data-testid="pref-lock-fps"');
    expect(html).toContain('data-testid="pref-glow"');
  });
});

describe('习惯页', () => {
  it('界面配色、气泡示例、快捷按键与版本说明都在这一页', () => {
    const html = renderToStaticMarkup(
      <AppearancePage presentation={presentation()} notify={noop} appVersion="9.9.9" />,
    );
    expect(html).toContain('data-testid="theme-studio"');
    expect(html).toContain('data-testid="bubble-preview"');
    expect(html).toContain('data-testid="pref-hover-actions"');
    expect(html).toContain('data-testid="habits-update-info"');
    expect(html).toContain('9.9.9');
    // 形象与大小不再在这一页。
    expect(html).not.toContain('data-testid="pref-figure-minimal"');
    expect(html).not.toContain('data-testid="pref-size-normal"');
  });

  it('没有本机记录：只说这件事，不画能点的开关', () => {
    const html = renderToStaticMarkup(
      <AppearancePage presentation={presentation({ snapshot: null })} notify={noop} />,
    );
    expect(html).toContain('没有可用的外观记录');
    expect(html).not.toContain('data-testid="bubble-preview"');
  });
});
