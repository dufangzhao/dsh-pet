/**
 * 设置台的语音设置：一条连接上的语音偏好与 ASR 提供者。
 *
 * 与文字模型表单分开：保存语音设置不该改文字连接、重建 Core 或结束已受理的工作。
 * 密钥只能由服务操作员在服务侧写入（`credential.writable` 恒为 false），所以这里
 * 没有密码框，只如实说「由服务侧写入」。
 *
 * 「测试连接」走的是服务端真的一次转写握手：它验证的是当前这条绑定，不是这份草稿。
 */
import { useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { VoiceSettings, type VoiceSettingsActions } from '@pet/text-client/voice-input-ui';
import {
  errorMessage,
  type VoiceAsrSettings,
  type VoiceProviderView,
  type VoiceView,
} from '@pet/contracts';

import { Button, Card } from '../minimal-ui/controls.js';
import { Icon } from '../minimal-ui/icons.js';
import type { CompanionView } from '../../shared/use-companion.js';
import type { VoiceController } from '@pet/text-client/voice-input-ui';

import '@pet/text-client/voice-input.css';

export interface VoiceCardProps {
  readonly companion: CompanionView;
  readonly voice: VoiceController;
  readonly notify: (message: string, tone: 'ok' | 'danger') => void;
}

/** 当前生效的转写提供者；语音页的网关区也用它，不另读一份。 */
export function asrProviderOf(view: VoiceView | null): VoiceProviderView | null {
  if (view === null) return null;
  return view.providers.find((item) => item.providerRef === view.feature.providerRef) ?? null;
}

/** 一次测试的结论只属于它验过的配置。 */
interface AsrTest {
  readonly key: string;
  readonly ok: boolean;
  readonly text: string;
}

export function VoiceCard({ companion, voice, notify }: VoiceCardProps): JSX.Element {
  const state = companion.state;
  const [open, setOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<AsrTest | null>(null);
  const connectionId = state?.connectionId ?? null;
  const view = voice.view;
  const provider = asrProviderOf(view);
  const testKey =
    connectionId && provider?.bindingId && view
      ? `${connectionId}:${provider.bindingId}:${view.feature.configRevision}`
      : null;
  const testKeyRef = useRef(testKey);
  const ticket = useRef(0);

  useEffect(() => {
    setOpen(false);
  }, [connectionId]);

  useLayoutEffect(() => {
    testKeyRef.current = testKey;
    setTesting(false);
    setTest(null);
    return () => {
      ticket.current += 1;
    };
  }, [testKey]);

  const actions: VoiceSettingsActions | null =
    connectionId === null
      ? null
      : {
          saveFeature: async (command) => {
            const result = await companion.saveVoiceSettings(command);
            voice.reload();
            if (!result.ok) return { ok: false, error: errorMessage(result.error) };
            notify('语音偏好已保存。', 'ok');
            return { ok: true, error: null, view: result.value };
          },
          saveProvider: async (command: {
            providerRef: string;
            expectedRevision: number;
            settings: VoiceAsrSettings;
          }) => {
            const result = await companion.saveAsrProvider(command);
            voice.reload();
            if (!result.ok) return { ok: false, error: errorMessage(result.error) };
            notify('转写提供者已保存。', 'ok');
            return { ok: true, error: null, view: result.value };
          },
          // 桌面端同样只读目录；密钥写入这条通道根本不存在。
          readCatalog: async (input) => {
            const result = await companion.readAsrCatalog(input);
            return result.ok
              ? { ok: true, catalog: result.value }
              : { ok: false, error: errorMessage(result.error) };
          },
        };

  const summary =
    view === null
      ? '还没有读到语音设置。'
      : view.feature.source !== 'ready'
        ? '语音输入当前不可用。'
        : provider === null
          ? '还没有选择转写提供者。'
          : provider.readiness === 'configured'
            ? `可以录音 · ${provider.settings.modelRef}`
            : `未就绪：${provider.reason ?? '未知原因'}`;

  const canTest =
    state?.phase === 'live' && provider?.readiness === 'configured' && testKey !== null && !testing;

  /** 测试结论只在它验过的那条绑定仍然生效时显示。 */
  const shown = test?.key === testKey ? test : null;

  const runTest = async (): Promise<void> => {
    if (!canTest || testKeyRef.current !== testKey || provider.bindingId === null || view === null)
      return;
    const requested = (ticket.current += 1);
    const current = () => ticket.current === requested && testKeyRef.current === testKey;
    const bindingId = provider.bindingId;
    const providerRef = provider.providerRef;
    const expectedFeatureRevision = view.feature.configRevision;
    setTesting(true);
    setTest(null);
    try {
      const result = await companion.testAsrConnection({
        providerRef,
        bindingId,
        expectedFeatureRevision,
      });
      if (!current()) return;
      if (!result.ok) {
        setTest({ key: testKey, ok: false, text: errorMessage(result.error) });
        return;
      }
      const check = result.value.connectionCheck;
      setTest({
        key: testKey,
        ok: check?.status === 'passed',
        text: check?.status === 'passed' ? '连接测试通过' : '连接测试未通过，请检查网关与密钥。',
      });
      // 服务端回执里带着新的提供者状态：让同一份视图跟上，不另存第二份。
      voice.reload();
    } catch {
      if (current()) setTest({ key: testKey, ok: false, text: '测试请求没有送达。' });
    } finally {
      if (current()) setTesting(false);
    }
  };

  return (
    <Card
      title="语音输入"
      id="voice-card"
      testId="voice-card"
      action={
        <>
          <Button
            size="small"
            data-testid="voice-test"
            busy={testing}
            disabled={!canTest}
            onClick={() => void runTest()}
          >
            {testing ? '正在测试…' : '测试连接'}
          </Button>
          <Button
            size="small"
            icon={<Icon name="sliders" />}
            data-testid="voice-open"
            disabled={state === null || state.phase !== 'live'}
            onClick={() => setOpen(true)}
          >
            设置
          </Button>
        </>
      }
    >
      <p className="row__value" data-testid="voice-summary">
        {summary}
      </p>
      {shown === null ? null : (
        <p
          className={shown.ok ? 'status' : 'field__error'}
          role={shown.ok ? 'status' : 'alert'}
          data-tone={shown.ok ? 'ok' : 'danger'}
          data-testid="voice-test-result"
        >
          {shown.text}
        </p>
      )}
      {open ? (
        <VoiceSettings
          key={connectionId ?? 'no-connection'}
          open={open}
          view={view}
          live={state?.phase === 'live'}
          actions={actions}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </Card>
  );
}
