/**
 * 首用语音步骤的受控回归：不装 DOM、不碰设备。
 *
 * 仓库里没有 jsdom/testing-library，所以这里用最小 React 替身驱动**真实**的
 * VoiceSetupStep/VoiceChannel：hook 槽按调用顺序排列（与 React 相同），
 * useState 的 setter 真的触发重渲染，useEffect 按依赖决定是否重跑，
 * useImperativeHandle 真的把 verify 写进 ref。
 *
 * 桥是按脚本返回的替身，因此断言的是组件自己的判定：
 * 手填的完整 ID 真的被保存、真的被测试、身份一变旧通过就作废。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Result,
  SpeechProviderCommand,
  VoiceProviderCommand,
  VoiceSettingsCommand,
  SpeechCatalog,
  SpeechProviderView,
  SpeechView,
  VoiceCatalog,
  VoiceConnectionCheck,
  VoiceConnectionTest,
  VoiceProviderView,
  VoiceView,
} from '@pet/contracts';
import { makeError } from '@pet/contracts';

import { PET_COPY } from './copy.js';
import { VoiceSetupStep } from './VoiceSetupStep.js';
import type { CompanionView } from '../shared/use-companion.js';

const ASR_PROVIDER = 'pet.asr-magpie/magpie';
const TTS_PROVIDER = 'pet.tts-magpie/magpie';
const ASR_MODEL = 'xiaomi/mimo-v2.5-asr';
const TTS_MODEL = 'xiaomi/mimo-v2.5-tts';

// ---------------------------------------------------------------- React 替身

const harness = vi.hoisted(() => ({
  instances: new Map<string, { slots: unknown[] }>(),
  current: null as { slots: unknown[] } | null,
  cursor: 0,
  dirty: true,
  effects: [] as unknown[],
}));

vi.mock('react', () => {
  interface Slot {
    state?: unknown;
    ref?: { current: unknown };
    deps?: readonly unknown[];
    fn?: unknown;
    effect?: () => void | (() => void);
    effectDeps?: readonly unknown[];
    cleanup?: () => void;
  }
  const slot = (): Slot => {
    const instance = harness.current;
    if (instance === null) throw new Error('hook 只能在渲染中调用');
    const index = harness.cursor;
    harness.cursor += 1;
    const slots = instance.slots as Slot[];
    return (slots[index] ??= {});
  };
  const sameDeps = (left: readonly unknown[] | undefined, right: readonly unknown[] | undefined) =>
    left !== undefined &&
    right !== undefined &&
    left.length === right.length &&
    left.every((item, index) => Object.is(item, right[index]));
  return {
    forwardRef:
      (render: unknown) =>
      (props: Record<string, unknown>): unknown =>
        (render as (input: Record<string, unknown>, ref: unknown) => unknown)(props, props['ref']),
    useImperativeHandle: (ref: unknown, create: () => unknown): void => {
      slot();
      const target = ref as { current: unknown } | null;
      if (target !== null && typeof target === 'object') target.current = create();
    },
    useId: (): string => {
      slot();
      return 'test-id';
    },
    useState: <T>(initial: T): readonly [T, (next: unknown) => void] => {
      const entry = slot();
      if (!('state' in entry)) entry.state = initial;
      const setter = (next: unknown): void => {
        entry.state =
          typeof next === 'function' ? (next as (previous: T) => T)(entry.state as T) : next;
        harness.dirty = true;
      };
      return [entry.state as T, setter] as const;
    },
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]): void => {
      const entry = slot();
      if (sameDeps(entry.effectDeps, deps)) return;
      if (deps !== undefined) entry.effectDeps = [...deps];
      entry.effect = effect;
      harness.effects.push(entry);
    },
    useRef: <T>(initial: T): { current: T } => {
      const entry = slot();
      entry.ref ??= { current: initial };
      return entry.ref as { current: T };
    },
    useCallback: <T>(fn: T, deps: readonly unknown[]): T => {
      const entry = slot();
      if (entry.fn !== undefined && sameDeps(entry.deps, deps)) return entry.fn as T;
      entry.deps = [...deps];
      entry.fn = fn;
      return fn;
    },
  };
});

// ------------------------------------------------------------ 最小渲染器

interface VNode {
  tag: string;
  props: Record<string, unknown>;
  children: VNode[];
}

interface Slot {
  effect?: () => void | (() => void);
  cleanup?: () => void;
}

let root: VNode[] = [];
let rootElement: unknown = null;

function instanceAt(key: string): { slots: unknown[] } {
  const existing = harness.instances.get(key);
  if (existing !== undefined) return existing;
  const created = { slots: [] as unknown[] };
  harness.instances.set(key, created);
  return created;
}

function renderNode(node: unknown, key: string): VNode[] {
  if (node === null || node === undefined || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number')
    return [{ tag: '#text', props: { value: String(node) }, children: [] }];
  if (Array.isArray(node))
    return node.flatMap((child, index) => renderNode(child, `${key}.${index}`));
  const element = node as { type: unknown; props: Record<string, unknown> };
  if (element.type === Symbol.for('react.fragment'))
    return renderNode(element.props['children'], `${key}~`);
  if (typeof element.type === 'string')
    return [
      {
        tag: element.type,
        props: element.props,
        children: renderNode(element.props['children'], `${key}>`),
      },
    ];
  if (typeof element.type === 'function') {
    const instance = instanceAt(key);
    const previousCurrent = harness.current;
    const previousCursor = harness.cursor;
    harness.current = instance;
    harness.cursor = 0;
    let output: unknown;
    try {
      output = (element.type as (input: Record<string, unknown>) => unknown)(element.props);
    } finally {
      harness.current = previousCurrent;
      harness.cursor = previousCursor;
    }
    return renderNode(output, `${key}>`);
  }
  return [];
}

function runEffects(): void {
  const queue = harness.effects.splice(0) as Slot[];
  for (const entry of queue) {
    entry.cleanup?.();
    const off = entry.effect?.();
    if (typeof off === 'function') entry.cleanup = off;
    else delete entry.cleanup;
  }
}

function renderTree(): void {
  harness.effects.length = 0;
  if (rootElement === null) return;
  root = renderNode(rootElement, 'root');
  runEffects();
}

async function flush(): Promise<void> {
  for (let round = 0; round < 24; round += 1) {
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!harness.dirty) return;
    harness.dirty = false;
    renderTree();
  }
  throw new Error('渲染没有收敛：状态在反复变化');
}

function findAll(nodes: readonly VNode[], predicate: (node: VNode) => boolean): VNode[] {
  const found: VNode[] = [];
  const visit = (list: readonly VNode[]): void => {
    for (const node of list) {
      if (predicate(node)) found.push(node);
      visit(node.children);
    }
  };
  visit(nodes);
  return found;
}

function textOf(node: VNode): string {
  if (node.tag === '#text') return String(node.props['value']);
  return node.children.map(textOf).join('');
}

function only(nodes: readonly VNode[], what: string): VNode {
  const [first, second] = nodes;
  if (first === undefined || second !== undefined)
    throw new Error(`期望唯一匹配「${what}」，实际 ${nodes.length} 个`);
  return first;
}

function sectionOf(label: string): VNode {
  return only(
    findAll(root, (node) => node.tag === 'section' && textOf(node).includes(label)),
    label,
  );
}

function inside(nodes: readonly VNode[], predicate: (node: VNode) => boolean): VNode[] {
  return findAll(nodes, predicate);
}

function checkboxOf(label: string): VNode {
  return only(
    inside(
      sectionOf(label).children,
      (node) => node.tag === 'input' && node.props['type'] === 'checkbox',
    ),
    `${label} 的开关`,
  );
}

/** 按钮的可访问名称：有可见文字就用文字，纯图标按钮用 aria-label。 */
function nameOf(node: VNode): string {
  const label = node.props['aria-label'];
  return typeof label === 'string' ? label : textOf(node);
}

function buttonIn(label: string, text: string): VNode {
  return only(
    inside(sectionOf(label).children, (node) => node.tag === 'button' && nameOf(node) === text),
    `${label} 的「${text}」`,
  );
}

function button(text: string): VNode {
  return only(
    findAll(root, (node) => node.tag === 'button' && nameOf(node) === text),
    `「${text}」按钮`,
  );
}

function modelInput(label: string, kind: 'asr' | 'tts'): VNode {
  return only(
    inside(
      sectionOf(label).children,
      (node) => node.props['data-testid'] === `voice-model-${kind}`,
    ),
    `${kind} 模型输入框`,
  );
}

function showsText(text: string): boolean {
  return findAll(root, (node) => textOf(node) === text).length > 0;
}

function click(node: VNode): void {
  const handler = node.props['onClick'];
  if (typeof handler !== 'function') throw new Error('该元素没有 onClick');
  (handler as () => void)();
}

function change(node: VNode, value: string): void {
  const handler = node.props['onChange'];
  if (typeof handler !== 'function') throw new Error('该元素没有 onChange');
  (handler as (event: { target: { value: string } }) => void)({ target: { value } });
}

function toggleCheckbox(node: VNode, checked: boolean): void {
  const handler = node.props['onChange'];
  if (typeof handler !== 'function') throw new Error('该元素没有 onChange');
  (handler as (event: { target: { checked: boolean } }) => void)({ target: { checked } });
}

// -------------------------------------------------------------- 桥的替身

interface ChannelFake {
  enabled: boolean;
  modelRef: string;
  configRevision: number;
  bindingId: string | null;
  finishMode?: 'send' | 'review';
}

const deviceCalls: string[] = [];

function device(name: string): (...input: unknown[]) => Promise<never> {
  return () => {
    deviceCalls.push(name);
    return Promise.reject(new Error(name));
  };
}

function makeVoice(fake: ChannelFake): VoiceView {
  const provider: VoiceProviderView = {
    providerRef: ASR_PROVIDER,
    label: 'Magpie',
    synthetic: false,
    source: 'ready',
    configRevision: fake.configRevision,
    settings: {
      baseUrl: 'http://127.0.0.1:3425/v1',
      modelRef: fake.modelRef,
      authMode: 'local-client-id',
      protocol: 'mimo-native',
    },
    bindingId: fake.bindingId,
    credential: { available: true, writable: true, version: 'v1', source: 'local-client-id' },
    readiness: 'configured',
    reason: null,
  };
  return {
    version: 1,
    feature: {
      providerRef: ASR_PROVIDER,
      finishMode: fake.finishMode ?? 'review',
      source: fake.enabled ? 'ready' : 'disabled',
      configRevision: fake.configRevision,
    },
    providers: [provider],
  };
}

function makeSpeech(fake: ChannelFake): SpeechView {
  const provider: SpeechProviderView = {
    providerRef: TTS_PROVIDER,
    sourcePluginId: 'pet.tts-magpie',
    instanceId: 'default',
    providerId: 'magpie',
    label: 'Magpie',
    synthetic: false,
    source: 'ready',
    configRevision: fake.configRevision,
    settings: {
      baseUrl: 'http://127.0.0.1:3425/v1',
      modelRef: fake.modelRef,
      authMode: 'local-client-id',
      protocol: 'mimo-native-pcm16-sse',
      voice: 'mimo_default',
    },
    bindingId: fake.bindingId,
    credential: { available: true, writable: true, version: 'v1', source: 'local-client-id' },
    readiness: 'configured',
    reason: null,
  };
  return {
    version: 1,
    feature: {
      providerRef: TTS_PROVIDER,
      sourcePluginId: 'pet.tts-magpie',
      instanceId: 'default',
      source: fake.enabled ? 'ready' : 'disabled',
      configRevision: fake.configRevision,
    },
    providers: [provider],
  };
}

function passedCheck(input: VoiceConnectionTest): VoiceConnectionCheck {
  return {
    providerRef: input.providerRef,
    bindingId: input.bindingId,
    featureRevision: input.expectedFeatureRevision,
    status: 'passed',
    error: null,
  };
}

interface Backend {
  asr: ChannelFake;
  tts: ChannelFake;
  asrCatalog: VoiceCatalog;
  ttsCatalog: SpeechCatalog;
  calls: { method: string; input?: unknown }[];
  voiceListeners: (() => void)[];
  speechListeners: (() => void)[];
  asrTest: (input: VoiceConnectionTest) => Result<VoiceView> | Promise<Result<VoiceView>>;
  ttsTest: (input: VoiceConnectionTest) => Result<SpeechView> | Promise<Result<SpeechView>>;
  companion: CompanionView;
}

function makeBackend(
  over: { asr?: Partial<ChannelFake>; tts?: Partial<ChannelFake> } = {},
): Backend {
  const asr: ChannelFake = {
    enabled: false,
    modelRef: '',
    configRevision: 3,
    bindingId: 'binding-asr',
    ...over.asr,
  };
  const tts: ChannelFake = {
    enabled: false,
    modelRef: '',
    configRevision: 5,
    bindingId: 'binding-tts',
    ...over.tts,
  };
  const backend: Backend = {
    voiceListeners: [],
    speechListeners: [],
    asr,
    tts,
    asrCatalog: { providerRef: ASR_PROVIDER, bindingId: 'binding-asr', candidates: [] },
    ttsCatalog: { providerRef: TTS_PROVIDER, bindingId: 'binding-tts', candidates: [] },
    calls: [],
    asrTest: (input) => ({
      ok: true,
      value: { ...makeVoice(asr), connectionCheck: passedCheck(input) },
    }),
    ttsTest: (input) => ({
      ok: true,
      value: { ...makeSpeech(tts), connectionCheck: passedCheck(input) },
    }),
    companion: undefined as unknown as CompanionView,
  };
  const record = (method: string, input?: unknown): void => {
    backend.calls.push(input === undefined ? { method } : { method, input });
  };
  const saveVoice = (modelRef: string): VoiceView => {
    asr.modelRef = modelRef;
    asr.configRevision += 1;
    return makeVoice(asr);
  };
  const saveSpeech = (modelRef: string): SpeechView => {
    tts.modelRef = modelRef;
    tts.configRevision += 1;
    return makeSpeech(tts);
  };
  backend.companion = {
    state: { connectionId: 'conn-1' },
    readVoice: async () => {
      record('readVoice');
      return { ok: true, value: makeVoice(asr) };
    },
    readSpeech: async () => {
      record('readSpeech');
      return { ok: true, value: makeSpeech(tts) };
    },
    saveAsrProvider: async (command: VoiceProviderCommand) => {
      record('saveAsrProvider', command);
      return { ok: true, value: saveVoice(command.settings.modelRef) };
    },
    saveTtsProvider: async (command: SpeechProviderCommand) => {
      record('saveTtsProvider', command);
      return { ok: true, value: saveSpeech(command.settings.modelRef) };
    },
    saveVoiceSettings: async (command: VoiceSettingsCommand) => {
      record('saveVoiceSettings', command);
      asr.finishMode = command.finishMode;
      asr.configRevision += 1;
      return { ok: true, value: makeVoice(asr) };
    },
    readAsrCatalog: async () => {
      record('readAsrCatalog');
      return { ok: true, value: backend.asrCatalog };
    },
    readTtsCatalog: async () => {
      record('readTtsCatalog');
      return { ok: true, value: backend.ttsCatalog };
    },
    setVoiceEnabled: async (enabled: boolean) => {
      record('setVoiceEnabled', enabled);
      asr.enabled = enabled;
      return { ok: true, value: makeVoice(asr) };
    },
    setSpeechEnabled: async (enabled: boolean) => {
      record('setSpeechEnabled', enabled);
      tts.enabled = enabled;
      return { ok: true, value: makeSpeech(tts) };
    },
    testAsrConnection: async (input: VoiceConnectionTest) => {
      record('testAsrConnection', input);
      return backend.asrTest(input);
    },
    testTtsConnection: async (input: VoiceConnectionTest) => {
      record('testTtsConnection', input);
      return backend.ttsTest(input);
    },
    onVoiceChanged: (listener: () => void) => {
      backend.voiceListeners.push(listener);
      return () => {};
    },
    onSpeechChanged: (listener: () => void) => {
      backend.speechListeners.push(listener);
      return () => {};
    },
  } as unknown as CompanionView;
  return backend;
}

function stubWindow(): void {
  vi.stubGlobal('window', {
    petVoice: {
      version: 1,
      getState: async () => ({
        ok: true,
        value: {
          version: 1,
          revision: 1,
          connectionId: 'conn-1',
          phase: 'idle',
          captureId: null,
          samples: 0,
          cleanup: 'settled',
          error: null,
        },
      }),
      onChanged: () => () => {},
      begin: device('voice.begin'),
      readCaptureResult: device('voice.readCaptureResult'),
      captureReady: device('voice.captureReady'),
      pushAudio: device('voice.pushAudio'),
      finishCapture: device('voice.finishCapture'),
      cancelCapture: device('voice.cancelCapture'),
      reportCaptureError: device('voice.reportCaptureError'),
      reportCaptureReleased: device('voice.reportCaptureReleased'),
    },
    petSharedSpeech: {
      version: 1,
      getState: async () => ({
        ok: true,
        value: {
          version: 1,
          revision: 1,
          connectionId: 'conn-1',
          appliedBinding: null,
          source: 'ready',
          phase: 'idle',
          generating: false,
          playing: false,
          queued: 0,
          current: null,
          messageId: null,
          segmentCount: 0,
          completedSegments: 0,
          receivedFrames: 0,
          endedFrames: 0,
          outcome: 'pending',
          localCleanup: 'settled',
          remoteCleanup: 'settled',
          error: null,
          reason: null,
        },
      }),
      onChanged: () => () => {},
      setEnabled: device('speech.setEnabled'),
      stop: device('speech.stop'),
      playerReady: device('speech.playerReady'),
      consume: device('speech.consume'),
    },
  });
}

async function mount(
  backend: Backend,
  onContinue: () => Promise<boolean>,
  onSkip?: () => Promise<boolean>,
): Promise<void> {
  harness.instances.clear();
  harness.effects.length = 0;
  harness.current = null;
  harness.cursor = 0;
  harness.dirty = true;
  rootElement = {
    type: VoiceSetupStep,
    props:
      onSkip === undefined
        ? { companion: backend.companion, onContinue }
        : { companion: backend.companion, onContinue, onSkip },
  };
  root = [];
  await flush();
}

beforeEach(() => {
  deviceCalls.length = 0;
  stubWindow();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------- 用例

describe('首用语音：目录缺目标时手填完整模型 ID', () => {
  it('候选展开时支持筛选、Escape 收起和方向键选模', async () => {
    const label = PET_COPY.firstRunVoiceAsrEnable;
    const alternate = 'fixture/alternate-asr';
    const backend = makeBackend({ asr: { enabled: true, modelRef: ASR_MODEL } });
    backend.asrCatalog = {
      ...backend.asrCatalog,
      candidates: [ASR_MODEL, alternate].map((modelRef) => ({
        modelRef,
        label: modelRef,
        role: 'asr',
        classification: 'metadata',
        protocol: 'mimo-native',
        selectable: true,
        reason: null,
      })),
    };
    await mount(backend, async () => true);
    const open = () => click(buttonIn(label, '展开候选模型'));
    const options = () => findAll(root, (node) => node.props['role'] === 'option');
    const values = () => options().map((option) => option.props['data-value']);
    const press = (key: string) => {
      const combo = only(
        inside(sectionOf(label).children, (node) => node.props['className'] === 'cs-combo'),
        '模型输入与展开按钮的共同容器',
      );
      const event = { key, nativeEvent: {}, preventDefault: vi.fn(), stopPropagation: vi.fn() };
      (combo.props['onKeyDown'] as (event: unknown) => void)(event);
      return event;
    };

    open();
    await flush();
    expect(values()).toEqual([ASR_MODEL, alternate]);
    const selected = only(
      options().filter((option) => option.props['aria-selected'] === true),
      '当前模型',
    );
    expect(selected.props['data-value']).toBe(ASR_MODEL);
    expect(selected.children.some((child) => child.props['className'] === 'cs-check')).toBe(true);

    change(modelInput(label, 'asr'), 'alternate');
    await flush();
    expect(values()).toEqual([alternate]);
    open();
    await flush();
    expect(options()).toHaveLength(0);
    open();
    await flush();
    expect(values()).toEqual([ASR_MODEL, alternate]);

    const escape = press('Escape');
    expect(escape.stopPropagation).toHaveBeenCalledOnce();
    expect(escape.preventDefault).toHaveBeenCalledOnce();
    await flush();
    expect(options()).toHaveLength(0);
    expect(modelInput(label, 'asr').props['aria-expanded']).toBe(false);

    open();
    await flush();
    press('ArrowDown');
    await flush();
    const active = only(
      options().filter((option) => option.props['data-active'] === 'true'),
      '键盘高亮候选',
    );
    expect(active.props['data-value']).toBe(alternate);
    expect(modelInput(label, 'asr').props['aria-activedescendant']).toBe(active.props['id']);
    expect(press('Enter').preventDefault).toHaveBeenCalledOnce();
    await flush();
    expect(modelInput(label, 'asr').props['value']).toBe(alternate);
    expect(options()).toHaveLength(0);
  });

  it('目录为空也能手填、保存并只按真实测试结果标记通过', async () => {
    const backend = makeBackend({ asr: { finishMode: 'send' } });
    const onContinue = vi.fn(async () => true);
    await mount(backend, onContinue);

    toggleCheckbox(checkboxOf(PET_COPY.firstRunVoiceAsrEnable), true);
    await flush();

    expect(showsText(PET_COPY.firstRunVoiceCatalogEmpty)).toBe(true);
    const field = modelInput(PET_COPY.firstRunVoiceAsrEnable, 'asr');
    expect(field.props['type']).toBe('text');
    expect(field.props['disabled']).toBe(false);
    change(field, ASR_MODEL);
    await flush();

    expect(modelInput(PET_COPY.firstRunVoiceAsrEnable, 'asr').props['value']).toBe(ASR_MODEL);
    expect(showsText(PET_COPY.firstRunVoiceTestPassed)).toBe(false);

    click(buttonIn(PET_COPY.firstRunVoiceAsrEnable, PET_COPY.firstRunVoiceTestConnection));
    await flush();

    const saved = backend.calls.find((call) => call.method === 'saveAsrProvider');
    expect(saved?.input).toMatchObject({
      providerRef: ASR_PROVIDER,
      expectedRevision: 3,
      settings: { modelRef: ASR_MODEL },
    });
    const mode = backend.calls.find((call) => call.method === 'saveVoiceSettings');
    expect(mode?.input).toMatchObject({ finishMode: 'review', expectedRevision: 4 });
    const tested = backend.calls.find((call) => call.method === 'testAsrConnection');
    expect(tested?.input).toEqual({
      providerRef: ASR_PROVIDER,
      bindingId: 'binding-asr',
      expectedFeatureRevision: 5,
    });
    expect(showsText(PET_COPY.firstRunVoiceTestPassed)).toBe(true);
    expect(showsText(PET_COPY.firstRunVoiceTestRequired)).toBe(false);

    click(button(PET_COPY.firstRunVoiceSave));
    await flush();
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(deviceCalls).toEqual([]);
  });

  it('改掉已通过的 ID 立即作废，必须重新测试', async () => {
    const backend = makeBackend();
    const onContinue = vi.fn(async () => true);
    await mount(backend, onContinue);

    toggleCheckbox(checkboxOf(PET_COPY.firstRunVoiceAsrEnable), true);
    await flush();
    change(modelInput(PET_COPY.firstRunVoiceAsrEnable, 'asr'), ASR_MODEL);
    await flush();
    click(buttonIn(PET_COPY.firstRunVoiceAsrEnable, PET_COPY.firstRunVoiceTestConnection));
    await flush();
    expect(showsText(PET_COPY.firstRunVoiceTestPassed)).toBe(true);

    change(modelInput(PET_COPY.firstRunVoiceAsrEnable, 'asr'), 'xiaomi/mimo-v2.5-asr-preview');
    await flush();

    expect(showsText(PET_COPY.firstRunVoiceTestPassed)).toBe(false);
    expect(showsText(PET_COPY.firstRunVoiceTestRequired)).toBe(true);
    click(button(PET_COPY.firstRunVoiceSave));
    await flush();
    expect(onContinue).not.toHaveBeenCalled();
  });

  it('测试失败给出真实错误，改正后可以继续', async () => {
    const backend = makeBackend();
    backend.asrTest = (input) => ({
      ok: true,
      value: {
        ...makeVoice(backend.asr),
        connectionCheck: {
          providerRef: input.providerRef,
          bindingId: input.bindingId,
          featureRevision: input.expectedFeatureRevision,
          status: 'failed',
          error: makeError('network'),
        },
      },
    });
    const onContinue = vi.fn(async () => true);
    await mount(backend, onContinue);

    toggleCheckbox(checkboxOf(PET_COPY.firstRunVoiceAsrEnable), true);
    await flush();
    change(modelInput(PET_COPY.firstRunVoiceAsrEnable, 'asr'), ASR_MODEL);
    await flush();
    click(buttonIn(PET_COPY.firstRunVoiceAsrEnable, PET_COPY.firstRunVoiceTestConnection));
    await flush();

    expect(showsText('网络不可用')).toBe(true);
    expect(showsText(PET_COPY.firstRunVoiceTestPassed)).toBe(false);

    // 失败后仍然可以关闭这一路并继续。
    toggleCheckbox(checkboxOf(PET_COPY.firstRunVoiceAsrEnable), false);
    await flush();
    click(button(PET_COPY.firstRunVoiceSave));
    await flush();
    expect(onContinue).toHaveBeenCalledTimes(1);
  });
});

describe('首用语音：连接测试没有回执', () => {
  // flush() 靠真实定时器等待渲染收敛，而超时分支必须把 60 秒看门狗快进过去，
  // 所以这一段换成一个同样收敛、但用假定时器推进的等待器。
  async function flushTimers(): Promise<void> {
    for (let round = 0; round < 24; round += 1) {
      for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
      if (!harness.dirty) return;
      harness.dirty = false;
      renderTree();
    }
    throw new Error('渲染没有收敛：状态在反复变化');
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('测试一直不返回，超时后给出可重试的失败并挡住保存', async () => {
    const backend = makeBackend();
    // 服务端 45 秒、界面 60 秒都会超时；这里让请求永远悬着，只有看门狗能结束它。
    backend.asrTest = () => new Promise<never>(() => undefined);
    const onContinue = vi.fn(async () => true);
    await mount(backend, onContinue);

    toggleCheckbox(checkboxOf(PET_COPY.firstRunVoiceAsrEnable), true);
    await flush();
    change(modelInput(PET_COPY.firstRunVoiceAsrEnable, 'asr'), ASR_MODEL);
    await flush();

    vi.useFakeTimers();
    try {
      click(buttonIn(PET_COPY.firstRunVoiceAsrEnable, PET_COPY.firstRunVoiceTestConnection));
      await flushTimers();
      expect(showsText(PET_COPY.firstRunVoiceTesting)).toBe(true);

      // 不到期限不能自行结束：否则「测试中」只是个过场。
      await vi.advanceTimersByTimeAsync(59_000);
      await flushTimers();
      expect(showsText(PET_COPY.firstRunVoiceTesting)).toBe(true);

      await vi.advanceTimersByTimeAsync(1_000);
      await flushTimers();

      expect(showsText(PET_COPY.firstRunVoiceTesting)).toBe(false);
      expect(showsText(PET_COPY.firstRunVoiceTestTimeout)).toBe(true);
      // 没有回执绝不能被当成已连接。
      expect(showsText(PET_COPY.firstRunVoiceTestPassed)).toBe(false);
      // 超时之后必须还能再试一次，否则用户被卡死在这一步。
      expect(
        buttonIn(PET_COPY.firstRunVoiceAsrEnable, PET_COPY.firstRunVoiceTestConnection).props[
          'disabled'
        ],
      ).toBe(false);
      // 没通过测试就不许保存。
      expect(button(PET_COPY.firstRunVoiceSave).props['disabled']).toBe(true);
      expect(onContinue).not.toHaveBeenCalled();
      // 全程不碰麦克风和播放器。
      expect(deviceCalls).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('首用语音：测试期间的连接状态推送', () => {
  it('ASR 测试返回前换了一份连接状态，仍采纳这次通过结果', async () => {
    const backend = makeBackend();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    backend.asrTest = async (input) => {
      await gate;
      return {
        ok: true,
        value: { ...makeVoice(backend.asr), connectionCheck: passedCheck(input) },
      };
    };
    const onContinue = vi.fn(async () => true);
    await mount(backend, onContinue);
    toggleCheckbox(checkboxOf(PET_COPY.firstRunVoiceAsrEnable), true);
    await flush();
    change(modelInput(PET_COPY.firstRunVoiceAsrEnable, 'asr'), ASR_MODEL);
    await flush();
    click(buttonIn(PET_COPY.firstRunVoiceAsrEnable, PET_COPY.firstRunVoiceTestConnection));
    await flush();
    expect(showsText(PET_COPY.firstRunVoiceTesting)).toBe(true);

    // 本地 Agent 在测试期间推送连接状态：useCompanion 换了一份状态和回调。
    const companion = backend.companion as unknown as Record<string, unknown>;
    const churned: Record<string, unknown> = {
      ...companion,
      state: { ...(companion['state'] as object) },
    };
    for (const [key, value] of Object.entries(companion))
      if (typeof value === 'function')
        churned[key] = (...args: unknown[]) => (value as (...inner: unknown[]) => unknown)(...args);
    rootElement = { type: VoiceSetupStep, props: { companion: churned, onContinue } };
    renderTree();
    await flush();
    expect(showsText(PET_COPY.firstRunVoiceTesting)).toBe(true);

    release();
    await flush();
    expect(showsText(PET_COPY.firstRunVoiceTestPassed)).toBe(true);
    expect(showsText(PET_COPY.firstRunVoiceTestRequired)).toBe(false);
  });

  it('TTS 测试返回前换了一份连接状态，仍采纳这次通过结果', async () => {
    const backend = makeBackend();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    backend.ttsTest = async (input) => {
      await gate;
      return {
        ok: true,
        value: { ...makeSpeech(backend.tts), connectionCheck: passedCheck(input) },
      };
    };
    const onContinue = vi.fn(async () => true);
    await mount(backend, onContinue);
    toggleCheckbox(checkboxOf(PET_COPY.firstRunVoiceTtsEnable), true);
    await flush();
    change(modelInput(PET_COPY.firstRunVoiceTtsEnable, 'tts'), TTS_MODEL);
    await flush();
    click(buttonIn(PET_COPY.firstRunVoiceTtsEnable, PET_COPY.firstRunVoiceTestConnection));
    await flush();
    expect(showsText(PET_COPY.firstRunVoiceTesting)).toBe(true);

    const companion = backend.companion as unknown as Record<string, unknown>;
    const churned: Record<string, unknown> = {
      ...companion,
      state: { ...(companion['state'] as object) },
    };
    for (const [key, value] of Object.entries(companion))
      if (typeof value === 'function')
        churned[key] = (...args: unknown[]) => (value as (...inner: unknown[]) => unknown)(...args);
    rootElement = { type: VoiceSetupStep, props: { companion: churned, onContinue } };
    renderTree();
    await flush();
    expect(showsText(PET_COPY.firstRunVoiceTesting)).toBe(true);

    release();
    await flush();
    expect(showsText(PET_COPY.firstRunVoiceTestPassed)).toBe(true);
    expect(showsText(PET_COPY.firstRunVoiceTestRequired)).toBe(false);
  });
});

describe('首用语音：测试期间的服务推送', () => {
  it('ASR 测试中解绑并停用供应商，旧的通过回执不能恢复连接', async () => {
    const label = PET_COPY.firstRunVoiceAsrEnable;
    const backend = makeBackend({ asr: { enabled: true, modelRef: ASR_MODEL } });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    backend.asrTest = async (input) => {
      const testedView = makeVoice(backend.asr);
      await gate;
      return { ok: true, value: { ...testedView, connectionCheck: passedCheck(input) } };
    };
    await mount(backend, async () => true);
    click(buttonIn(label, PET_COPY.firstRunVoiceTestConnection));
    await flush();
    expect(showsText(PET_COPY.firstRunVoiceTesting)).toBe(true);
    expect(backend.calls.map((call) => call.method)).toContain('testAsrConnection');

    backend.asr.bindingId = null;
    backend.asr.enabled = false;
    for (const listener of backend.voiceListeners) listener();
    await flush();
    expect(checkboxOf(label).props['checked']).toBe(false);
    expect(showsText(PET_COPY.firstRunVoiceTesting)).toBe(false);
    expect(showsText(PET_COPY.firstRunVoiceTestStale)).toBe(true);

    release();
    await flush();
    expect(checkboxOf(label).props['checked']).toBe(false);
    expect(showsText(PET_COPY.firstRunVoiceTestStale)).toBe(true);
    expect(showsText(PET_COPY.firstRunVoiceTestPassed)).toBe(false);
  });

  it('测试中收到语音状态推送，仍保持「测试中」并采纳这次结果', async () => {
    const backend = makeBackend();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    backend.ttsTest = async (input) => {
      await gate;
      return {
        ok: true,
        value: { ...makeSpeech(backend.tts), connectionCheck: passedCheck(input) },
      };
    };
    const onContinue = vi.fn(async () => true);
    await mount(backend, onContinue);
    toggleCheckbox(checkboxOf(PET_COPY.firstRunVoiceTtsEnable), true);
    await flush();
    change(modelInput(PET_COPY.firstRunVoiceTtsEnable, 'tts'), TTS_MODEL);
    await flush();
    click(buttonIn(PET_COPY.firstRunVoiceTtsEnable, PET_COPY.firstRunVoiceTestConnection));
    await flush();
    expect(showsText(PET_COPY.firstRunVoiceTesting)).toBe(true);

    // 服务在生成测试音频时推送语音状态；刷新不能把「测试中」打回「请先测试连接」。
    for (const listener of backend.speechListeners) listener();
    await flush();
    expect(showsText(PET_COPY.firstRunVoiceTesting)).toBe(true);

    release();
    await flush();
    expect(showsText(PET_COPY.firstRunVoiceTestPassed)).toBe(true);
  });

  it('测试期间配置真的变了，回执不能静默丢掉，要提示重新测试', async () => {
    const backend = makeBackend();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    backend.ttsTest = async (input) => {
      await gate;
      return {
        ok: true,
        value: { ...makeSpeech(backend.tts), connectionCheck: passedCheck(input) },
      };
    };
    const onContinue = vi.fn(async () => true);
    await mount(backend, onContinue);
    toggleCheckbox(checkboxOf(PET_COPY.firstRunVoiceTtsEnable), true);
    await flush();
    change(modelInput(PET_COPY.firstRunVoiceTtsEnable, 'tts'), TTS_MODEL);
    await flush();
    click(buttonIn(PET_COPY.firstRunVoiceTtsEnable, PET_COPY.firstRunVoiceTestConnection));
    await flush();

    backend.tts.configRevision += 1;
    for (const listener of backend.speechListeners) listener();
    await flush();

    release();
    await flush();
    expect(showsText(PET_COPY.firstRunVoiceTestStale)).toBe(true);
    expect(showsText(PET_COPY.firstRunVoiceTestPassed)).toBe(false);
  });
});

describe('首用语音：两路各自独立', () => {
  it('ASR 的草稿和开关不碰 TTS', async () => {
    const backend = makeBackend();
    await mount(
      backend,
      vi.fn(async () => true),
    );

    toggleCheckbox(checkboxOf(PET_COPY.firstRunVoiceAsrEnable), true);
    await flush();
    change(modelInput(PET_COPY.firstRunVoiceAsrEnable, 'asr'), ASR_MODEL);
    await flush();

    expect(checkboxOf(PET_COPY.firstRunVoiceTtsEnable).props['checked']).toBe(false);
    expect(
      inside(
        sectionOf(PET_COPY.firstRunVoiceTtsEnable).children,
        (node) => node.tag === 'input' && node.props['type'] === 'text',
      ),
    ).toHaveLength(0);

    toggleCheckbox(checkboxOf(PET_COPY.firstRunVoiceTtsEnable), true);
    await flush();
    expect(modelInput(PET_COPY.firstRunVoiceTtsEnable, 'tts').props['value']).toBe('');
    expect(modelInput(PET_COPY.firstRunVoiceAsrEnable, 'asr').props['value']).toBe(ASR_MODEL);

    change(modelInput(PET_COPY.firstRunVoiceTtsEnable, 'tts'), TTS_MODEL);
    await flush();
    click(buttonIn(PET_COPY.firstRunVoiceTtsEnable, PET_COPY.firstRunVoiceTestConnection));
    await flush();

    expect(backend.calls.some((call) => call.method === 'saveTtsProvider')).toBe(true);
    expect(backend.calls.some((call) => call.method === 'saveAsrProvider')).toBe(false);
    expect(backend.calls.filter((call) => call.method === 'testAsrConnection')).toHaveLength(0);
    expect(backend.calls.filter((call) => call.method === 'testTtsConnection')).toHaveLength(1);
    expect(deviceCalls).toEqual([]);
  });

  it('两路都关也能保存继续，全程不碰麦克风和播放器', async () => {
    const backend = makeBackend();
    const onContinue = vi.fn(async () => true);
    await mount(backend, onContinue);

    expect(button(PET_COPY.firstRunVoiceSave).props['disabled']).toBe(false);
    click(button(PET_COPY.firstRunVoiceSave));
    await flush();

    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(backend.calls.some((call) => call.method === 'testAsrConnection')).toBe(false);
    expect(backend.calls.some((call) => call.method === 'testTtsConnection')).toBe(false);
    expect(deviceCalls).toEqual([]);
  });

  it('跳过不写任何配置', async () => {
    const backend = makeBackend();
    const onContinue = vi.fn(async () => true);
    const onSkip = vi.fn(async () => true);
    await mount(backend, onContinue, onSkip);

    click(button(PET_COPY.firstRunVoiceSkip));
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(onContinue).not.toHaveBeenCalled();
    expect(deviceCalls).toEqual([]);
  });
});
