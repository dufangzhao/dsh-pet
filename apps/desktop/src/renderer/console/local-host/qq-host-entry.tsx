import {
  QQ_ONEBOT_PLUGIN_ID,
  errorMessage,
  type DesktopLocalHostState,
  type QQSetupState,
  type Result,
} from '@pet/contracts';
import { useCallback, useEffect, useRef, useState, type JSX } from 'react';

import {
  QQ_CLIENT_CHOICES,
  QQ_CLIENT_HINT,
  QQ_CLIENT_LABELS,
  useQQManagementAddress,
  useQQSetup,
  type QQSetupView,
} from '../../shared/use-qq-setup.js';
import { OfficialQQSettings } from '../../shared/official-qq-settings.js';
import { Button, Card, Field, Select, Status } from '../minimal-ui/controls.js';
import { canStartHost, hostErrorText, hostLabel, nativeLabel } from './local-host-view.js';
import { readLocalHostBridge } from './read-bridge.js';
import './local-host.css';

function HostControls({ onOpenDetails }: { onOpenDetails: () => void }): JSX.Element {
  const bridge = readLocalHostBridge();
  const [state, setState] = useState<DesktopLocalHostState | null>(null);
  const [busy, setBusy] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const readId = useRef(0);
  const mounted = useRef(false);
  const pending = useRef(false);

  const refresh = useCallback(async () => {
    if (!bridge) return;
    const id = ++readId.current;
    try {
      const result = await bridge.getState();
      if (!mounted.current || id !== readId.current) return;
      if (!result.ok) {
        setReadError(errorMessage(result.error));
        return;
      }
      setReadError(null);
      setState((current) =>
        current && current.revision > result.value.revision ? current : result.value,
      );
    } catch {
      if (mounted.current && id === readId.current) setReadError('无法读取宿主状态。');
    }
  }, [bridge]);

  useEffect(() => {
    mounted.current = true;
    const off = bridge?.onChanged(() => void refresh());
    void refresh();
    return () => {
      mounted.current = false;
      off?.();
    };
  }, [bridge, refresh]);

  async function act(command: () => Promise<Result<DesktopLocalHostState>>) {
    if (readError || pending.current) return;
    pending.current = true;
    setBusy(true);
    setActionError(null);
    try {
      const result = await command();
      if (mounted.current && !result.ok) setActionError(hostErrorText(result.error));
    } catch {
      if (mounted.current) setActionError('操作结果无法确认，请核对宿主状态后重试。');
    } finally {
      if (mounted.current) await refresh();
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const target = state?.phase === 'running' ? state.view?.identity : null;
  const source =
    state?.phase === 'running' &&
    state.view?.sources.find(
      (row) => row.sourcePluginId === QQ_ONEBOT_PLUGIN_ID && row.protocol === 'onebot-v11',
    );
  const label = !bridge ? '不可用' : readError ? '状态未知' : state ? hostLabel(state) : '读取中';
  const error = readError ?? actionError ?? (state?.error ? hostErrorText(state.error) : null);
  const blocked = busy || !!readError;
  return (
    <section className="qq-host-controls" aria-label="本机 QQ 接入宿主" aria-busy={busy}>
      <div className="host-sub__head">
        <h3 className="host-subtitle">本机 QQ 接入宿主</h3>
        <span role="status" data-testid="qq-host-phase">
          <Status
            tone={readError || state?.phase === 'failed' ? 'danger' : target ? 'ok' : 'muted'}
          >
            {label}
          </Status>
        </span>
      </div>
      {!bridge ? <p className="host-note">当前设置窗口无法管理本机宿主。</p> : null}
      {source && !readError ? (
        <p className="host-note">OneBot {nativeLabel(source.phase)}</p>
      ) : null}
      {error ? (
        <p role="alert" className="field__error">
          {error}
        </p>
      ) : null}
      <div className="host-actions">
        {bridge ? (
          target ? (
            <Button
              disabled={blocked}
              onClick={() =>
                void act(() => bridge.stop({ hostId: target.hostId, bootId: target.bootId }))
              }
            >
              停止本机接入
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={blocked || !state || !canStartHost(state)}
              onClick={() => void act(() => bridge.start())}
            >
              启动本机接入
            </Button>
          )
        ) : null}
        <Button variant="ghost" onClick={onOpenDetails}>
          本机宿主与 Agent 设置
        </Button>
        {readError ? (
          <Button disabled={busy} onClick={() => void refresh()}>
            重新读取宿主
          </Button>
        ) : null}
      </div>
    </section>
  );
}

const CLIENT_OPTIONS = [
  { value: '', label: '请选择客户端' },
  ...QQ_CLIENT_CHOICES.map((choice) => ({
    value: choice,
    label: QQ_CLIENT_LABELS[choice],
  })),
];

function ClientSettings({
  setup,
  state,
}: {
  setup: QQSetupView;
  state: QQSetupState;
}): JSX.Element {
  const { selection, managementUrl, officialSource } = state;
  const address = useQQManagementAddress(setup);
  const blocked = setup.busy || !!setup.readError;

  return (
    <div className="host-sub" aria-busy={setup.busy}>
      <Field label="QQ 客户端">
        {({ inputId }) => (
          <Select
            id={inputId}
            options={CLIENT_OPTIONS}
            value={selection ?? ''}
            disabled={blocked}
            onChange={(event) => {
              const next = QQ_CLIENT_CHOICES.find((choice) => choice === event.currentTarget.value);
              void setup.progress(next ?? null);
            }}
          />
        )}
      </Field>
      {selection === 'official' && state.deferred ? (
        <Button disabled={blocked} onClick={() => void setup.progress(selection)}>
          继续接入
        </Button>
      ) : selection === 'official' && officialSource ? (
        <OfficialQQSettings
          setup={setup}
          official={officialSource}
          progressRevision={state.progressRevision}
        />
      ) : selection === 'official' ? (
        <p className="host-note">
          {!state.officialInstalled
            ? '本机未安装官方 QQ 机器人插件。'
            : state.hostPhase === 'running'
              ? '本机宿主未提供官方机器人配置。'
              : '请先启动本机接入以配置官方机器人。'}
        </p>
      ) : selection ? (
        <form
          className="qq-service-settings"
          onSubmit={(event) => {
            event.preventDefault();
            void address.save();
          }}
        >
          {managementUrl === null ? <p className="host-note">{QQ_CLIENT_HINT[selection]}</p> : null}
          <Field
            label="管理页地址（选填）"
            hint="填写实例的 HTTP 或 HTTPS 地址，省略账号、密码、查询参数和片段。清空后保存可移除地址。"
            {...(address.invalid && !address.stale
              ? { error: '请填写有效的 HTTP 或 HTTPS 管理页地址。' }
              : {})}
          >
            {({ inputId, describedBy, invalid }) => (
              <input
                id={inputId}
                aria-describedby={describedBy}
                aria-invalid={invalid || undefined}
                className="input"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                value={address.value}
                disabled={blocked}
                readOnly={address.stale}
                onChange={(event) => address.edit(event.currentTarget.value)}
              />
            )}
          </Field>
          {address.stale ? (
            <p role="status" className="host-note">
              接入设置已更新。请载入当前保存的地址后再编辑。
            </p>
          ) : null}
          <div className="host-actions">
            {address.stale ? (
              <Button disabled={blocked} onClick={address.reset}>
                载入已保存地址
              </Button>
            ) : (
              <Button type="submit" disabled={blocked || !address.dirty || address.invalid}>
                保存地址
              </Button>
            )}
            <Button
              variant="primary"
              disabled={blocked || address.dirty || managementUrl === null}
              onClick={() => void address.open()}
            >
              打开服务设置
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

export function QQHostEntry({ onOpenDetails }: { onOpenDetails: () => void }): JSX.Element {
  const setup = useQQSetup();
  return (
    <Card title="QQ" testId="qq-host-entry">
      <HostControls onOpenDetails={onOpenDetails} />
      {setup.state?.installed ? <ClientSettings setup={setup} state={setup.state} /> : null}
      {setup.state && !setup.state.installed ? (
        <p className="host-note">本机未检测到 QQ 接入插件。</p>
      ) : null}
      {!setup.available ? <p className="host-note">当前设置窗口无法读取 QQ 接入进度。</p> : null}
      {setup.available && !setup.state && !setup.readError ? (
        <p role="status" className="host-note">
          正在读取 QQ 接入进度…
        </p>
      ) : null}
      {setup.error ? (
        <div className="host-actions">
          <p role="alert" className="field__error">
            {setup.error}
          </p>
          <Button disabled={setup.busy} onClick={() => void setup.refresh()}>
            重新读取接入设置
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
