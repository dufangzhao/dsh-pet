/** Agent 连接与手动更换目标。令牌仅在当前连接尝试中留在输入框。 */
import { createReadOnlyModelTransport, ModelDialog } from '@pet/text-client/model-ui';
import type {
  CompanionModelSaveCommand,
  CompanionModelTestCommand,
  DesktopLocalHostBridge,
  DesktopLocalAgentState,
} from '@pet/contracts';
import { errorMessage } from '@pet/contracts';
import { useEffect, useId, useRef, useState, type CSSProperties, type JSX } from 'react';

import { PetAvatar } from '../../pet/PetAvatar.js';
import { usePokeableAvatar } from '../preview-behavior.js';
import { PET_PALETTES } from '../palettes.js';
import { MagpieModelPicker } from '../../shared/MagpieModelPicker.js';
import { isLiveLocalAgent, magpieConnector } from '../../shared/magpie-model.js';
import type { CompanionView } from '../../shared/use-companion.js';
import type { LocalPresentationView } from '../../shared/use-local-presentation.js';
import { useDeploymentChoice, type DeploymentMode } from '../../shared/use-deployment-choice.js';
import {
  agentModeLabel,
  canConnect,
  canReconnect,
  clockTime,
  connectionView,
  endpointBaseline,
  endpointMoved,
  petStateOf,
  rebaseOnConnect,
  updatesConnection,
} from '../../shared/companion-state.js';
import {
  Button,
  Card,
  Field,
  IconButton,
  Status,
  type StatusTone,
} from '../minimal-ui/controls.js';
import { Icon } from '../minimal-ui/icons.js';
import type { VoiceController } from '@pet/text-client/voice-input-ui';

import '@pet/text-client/model.css';

export interface StartPageProps {
  companion: CompanionView;
  presentation: LocalPresentationView;
  voice: VoiceController;
  /**
   * 本地宿主的管理面（已冻结的 `DesktopLocalHostBridge`）。
   * 这个字段只为兼容旧调用保留；宿主现在有独立页面。
   */
  localHost?: DesktopLocalHostBridge | null;
  active?: boolean;
  notify: (message: string, tone: 'ok' | 'danger') => void;
}

const STATUS_TONE: Readonly<Record<string, StatusTone>> = {
  ok: 'ok',
  warn: 'warn',
  danger: 'danger',
  muted: 'muted',
  off: 'off',
};

export function localStatusView(
  local: DesktopLocalAgentState | null,
  companion: CompanionView['state'],
): { readonly label: string; readonly tone: StatusTone } | null {
  if (local === null) return null;
  if (local.phase === 'starting') return { label: '正在启动本地 Agent…', tone: 'warn' };
  if (local.phase === 'stopping') return { label: '正在停止本地 Agent…', tone: 'warn' };
  if (local.phase === 'failed') return { label: '启动失败', tone: 'danger' };
  if (local.phase === 'stopped') return { label: '未启动', tone: 'muted' };
  if (
    companion?.mode !== 'local-host' ||
    (companion.source === 'ready' && companion.phase === 'idle')
  )
    return { label: '已启动，未连接', tone: 'muted' };
  if (companion.phase === 'connecting') return { label: '启动成功，正在连接…', tone: 'warn' };
  const view = connectionView(companion);
  return { label: view.label, tone: toneOf(view.tone) };
}

function toneOf(tone: string): StatusTone {
  return STATUS_TONE[tone] ?? 'muted';
}

export function StartPage({ companion, notify, active = true }: StartPageProps): JSX.Element {
  const state = companion.state;
  const localAgent = state?.localAgent ?? null;
  // 地址和读入时的 Config 版本一起保留，外部更新不能覆盖这份草稿。
  const [draft, setDraft] = useState<{ baseUrl: string; revision: number | null } | null>(null);
  const [token, setToken] = useState('');
  const [missingAddress, setMissingAddress] = useState(false);
  const [missingToken, setMissingToken] = useState(false);
  const [asking, setAsking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const deployment = useDeploymentChoice();
  const addressInput = useRef<HTMLInputElement>(null);
  const tokenInput = useRef<HTMLInputElement>(null);
  const manualButton = useRef<HTMLButtonElement>(null);
  const formId = useId();
  const busy = submitting || state?.phase === 'connecting' || state?.phase === 'retiring';
  const eligible = companion.available && state?.source === 'ready';
  const canSubmit = state !== null && canConnect(state) && !busy;
  const effectiveMode: DeploymentMode | null = deployment.available ? deployment.mode : 'remote';
  const choosing = eligible && effectiveMode === 'unset';
  const canUseLocal = eligible && deployment.available;
  const remoteConnection = effectiveMode === 'remote' && state?.mode === 'remote';
  const localConnection =
    effectiveMode === 'local' && state?.mode === 'local-host' && localAgent?.phase === 'running';
  const switchToLocal = (): void => {
    setAsking(false);
    setToken('');
    void deployment.choose('local');
  };
  const chooseRemote = async (): Promise<void> => {
    if (!(await deployment.choose('remote'))) return;
    setDraft({ baseUrl: state?.baseUrl ?? '', revision: state?.configRevision ?? null });
    setMissingAddress(false);
    setMissingToken(false);
    setAsking(true);
  };
  const showForm = active && asking && eligible && effectiveMode === 'remote';
  const authFailed = state?.error?.code === 'auth-failed';
  const reconnect =
    state !== null &&
    (remoteConnection || localConnection) &&
    eligible &&
    canReconnect(state) &&
    !authFailed;
  const updates = state !== null && updatesConnection(state);
  const action = state?.phase === 'offline' ? '重新连接' : updates ? '更新连接' : '连接 Agent';
  const manualLabel =
    state?.phase === 'offline'
      ? '手动重新连接'
      : updates
        ? '更换 Agent 或管理令牌'
        : '手动连接 Agent';
  const movedUnderneath =
    state !== null && endpointMoved(draft?.revision ?? null, state.configRevision, submitting);

  useEffect(() => {
    if (!active || !eligible) {
      setAsking(false);
      setToken('');
    }
  }, [active, eligible]);

  useEffect(() => {
    if (!showForm) return;
    (addressInput.current?.value === '' ? addressInput.current : tokenInput.current)?.focus();
  }, [showForm]);

  const connection = state === null ? null : connectionView(state);

  const submit = async (): Promise<void> => {
    if (!showForm || !canSubmit || state === null || draft === null) return;
    const address = draft.baseUrl.trim();
    const secret = token.trim();
    setMissingAddress(address === '');
    setMissingToken(secret === '');
    if (address === '' || secret === '') {
      (address === '' ? addressInput.current : tokenInput.current)?.focus();
      return;
    }
    // 主进程可能先推送新版本再回执，pending 时不提示外部变更。
    setToken('');
    setAsking(false);
    setSubmitting(true);
    try {
      const result = await companion.connect({
        baseUrl: address,
        token: secret,
        expectedRevision: endpointBaseline(draft.revision, state.configRevision),
      });
      if (result.outcome === 'accepted') {
        setDraft({ ...draft, revision: rebaseOnConnect(result.configRevision, draft.revision) });
      } else if (result.outcome === 'failed' && result.error !== null) {
        notify(`连接没有建立。${result.error}`, 'danger');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const headline: { readonly label: string; readonly tone: StatusTone } | null = choosing
    ? { label: '未选择部署方式', tone: 'muted' }
    : eligible && effectiveMode === 'local'
      ? localStatusView(localAgent, state)
      : effectiveMode === 'remote' || (state !== null && !eligible)
        ? connection !== null
          ? { label: connection.label, tone: toneOf(connection.tone) }
          : null
        : null;
  const detail = effectiveMode === 'remote' ? (connection?.detail ?? null) : null;
  const showIdentity = (localConnection || remoteConnection) && state?.phase === 'live';

  return (
    <Card
      title="连接状态"
      id="connection-card"
      action={
        headline === null ? null : (
          <span data-testid="start-status">
            <Status tone={headline.tone}>{headline.label}</Status>
            {!showIdentity || state?.confirmedAt == null ? null : (
              <span className="row__value"> · 最后确认 {clockTime(state.confirmedAt)}</span>
            )}
          </span>
        )
      }
    >
      {companion.available ? null : (
        <p role="alert" data-testid="start-no-bridge">
          <Status tone="warn">当前无法从设置连接 Agent。</Status>
        </p>
      )}

      {detail === null ? null : (
        <p className="row__value" role="status">
          {detail}
        </p>
      )}
      {effectiveMode === 'remote' && state !== null && state.error !== null ? (
        <p className="field__error" role="alert" data-testid="start-error">
          {authFailed ? 'Agent 拒绝了管理令牌，请核对后重试。' : '这次未能连接 Agent。'}
        </p>
      ) : null}
      {companion.readError === null ? null : (
        <p className="field__error" role="alert">
          {companion.readError}
        </p>
      )}

      {deployment.error === null ? null : (
        <p className="field__error" role="alert" data-testid="start-deployment-error">
          {deployment.error}
        </p>
      )}

      {choosing ? (
        <div data-testid="start-deployment-choice">
          <p className="row__value">先选 Agent 的部署方式，之后随时可以在这里更改。</p>
          <div className="card__foot">
            <Button
              variant="primary"
              data-testid="start-choose-local"
              disabled={deployment.saving !== null}
              onClick={() => void deployment.choose('local')}
            >
              自动部署本地 Agent
            </Button>
            <Button
              variant="secondary"
              data-testid="start-choose-remote"
              disabled={deployment.saving !== null}
              onClick={() => void chooseRemote()}
            >
              连接远端 Agent
            </Button>
          </div>
        </div>
      ) : null}

      {eligible && effectiveMode === 'local' && localAgent !== null ? (
        <div className="rows" data-testid="start-local-mode">
          {localAgent.error !== null ? (
            <p className="field__error" role="alert" data-testid="start-local-error">
              {errorMessage(localAgent.error)}
            </p>
          ) : null}
          <div className="card__foot">
            {localAgent.phase === 'failed' || reconnect ? (
              <Button
                variant="primary"
                icon={<Icon name="refresh" />}
                data-testid="start-local-retry"
                disabled={deployment.saving !== null || busy}
                onClick={() =>
                  void (reconnect ? companion.reconnect() : deployment.choose('local'))
                }
              >
                {reconnect ? '重新连接' : '重新启动'}
              </Button>
            ) : null}
            <Button
              variant="secondary"
              data-testid="start-switch-to-remote"
              disabled={deployment.saving !== null}
              onClick={() => void chooseRemote()}
            >
              切换到远端 Agent
            </Button>
          </div>
        </div>
      ) : null}

      {showIdentity && state?.snapshot ? (
        <div className="rows" data-testid="start-identity">
          <Row label="Agent" value={state.snapshot.agent.name} />
          <Row label="回复方式" value={agentModeLabel(state.snapshot.agent)} />
          <Row label="人格修订" value={String(state.snapshot.agent.profileRevision)} />
          {remoteConnection ? <Row label="Agent 地址" value={state.baseUrl} /> : null}
        </div>
      ) : null}

      {companion.available && state === null && companion.loading ? (
        <p className="row__value" role="status">
          正在读取连接状态…
        </p>
      ) : null}
      {eligible && effectiveMode === 'remote' && state.phase === 'idle' ? (
        <p className="card__note">
          {state.baseUrl === ''
            ? '可手动连接一个已启动的 Agent。'
            : `已保存 Agent 地址 ${state.baseUrl}。`}
        </p>
      ) : null}
      {eligible && movedUnderneath ? (
        <p className="field__error" role="status" data-testid="start-address-moved">
          Agent 地址已在其他位置更新。你的原始草稿仍可在手动连接中核对。
        </p>
      ) : null}
      {companion.available && effectiveMode === 'remote' ? (
        <div className="card__foot">
          {reconnect ? (
            <Button
              variant="primary"
              icon={<Icon name="refresh" />}
              data-testid="start-reconnect"
              disabled={busy}
              onClick={() => void companion.reconnect()}
            >
              重新连接
            </Button>
          ) : null}
          {remoteConnection && state?.connectionId != null && eligible ? (
            <Button
              icon={<Icon name="unplug" />}
              data-testid="start-disconnect"
              disabled={busy}
              onClick={() => void companion.disconnect()}
            >
              断开连接
            </Button>
          ) : null}
          <Button
            ref={manualButton}
            disabled={!eligible || !canSubmit}
            variant={updates || reconnect ? 'secondary' : 'primary'}
            data-testid="start-ask-token"
            aria-expanded={showForm}
            aria-controls={showForm ? formId : undefined}
            onClick={() => {
              if (state === null || !canSubmit) return;
              if (showForm) {
                setToken('');
                setAsking(false);
                return;
              }
              setDraft(
                (current) => current ?? { baseUrl: state.baseUrl, revision: state.configRevision },
              );
              setMissingAddress(false);
              setMissingToken(false);
              setAsking(true);
            }}
          >
            {submitting ? '正在连接…' : manualLabel}
          </Button>
          {/* 只在有baseUrl或用户手动切到远端时显示返回按钮 */}
          {canUseLocal ? (
            <Button variant="ghost" data-testid="start-back-to-local" onClick={switchToLocal}>
              返回本地模式
            </Button>
          ) : null}
          <IconButton
            label="重新读取连接状态"
            data-testid="start-refresh"
            busy={companion.loading}
            onClick={companion.refresh}
          >
            <Icon name="refresh" />
          </IconButton>
        </div>
      ) : null}
      {showForm && draft !== null ? (
        <form
          id={formId}
          className="connection-form"
          data-testid="start-connect-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {movedUnderneath ? (
            <Button
              size="small"
              disabled={busy}
              data-testid="start-address-rebase"
              onClick={() => {
                setDraft({ baseUrl: state.baseUrl, revision: state.configRevision });
                setToken('');
                setMissingAddress(false);
                setMissingToken(false);
              }}
            >
              读取最新 Agent 地址
            </Button>
          ) : null}
          <Field
            label="Agent 地址"
            hint="填 Agent 启动时提供的地址，远程地址向部署者索取。本机独立启动默认是 http://127.0.0.1:4120。"
            {...(missingAddress ? { error: '请填写 Agent 地址。' } : {})}
          >
            {({ inputId, describedBy, invalid }) => (
              <input
                ref={addressInput}
                id={inputId}
                className="input"
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="http://127.0.0.1:4120"
                value={draft.baseUrl}
                disabled={busy}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                data-testid="start-address"
                onChange={(event) => {
                  setDraft({ ...draft, baseUrl: event.target.value });
                  setToken('');
                  setMissingAddress(false);
                  setMissingToken(false);
                }}
              />
            )}
          </Field>
          <Field
            label="Agent 管理令牌"
            hint="远程令牌向部署者索取。Windows 独立启动器使用 Agent 数据目录中的 operator-token 文件，直接启动则使用为服务设置的 COMPANION_TOKEN。"
            {...(missingToken ? { error: '请填写 Agent 管理令牌。' } : {})}
          >
            {({ inputId, describedBy, invalid }) => (
              <input
                ref={tokenInput}
                id={inputId}
                className="input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={token}
                disabled={busy}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                data-testid="start-token"
                onChange={(event) => {
                  setToken(event.target.value);
                  setMissingToken(false);
                }}
              />
            )}
          </Field>
          <p className="card__note">管理令牌只用于本次连接。退出桌宠后需重新输入。</p>
          <div className="card__foot">
            <Button
              type="submit"
              variant="primary"
              disabled={!canSubmit}
              data-testid="start-connect"
            >
              {action}
            </Button>
            <Button
              variant="ghost"
              data-testid="start-cancel-token"
              onClick={() => {
                setToken('');
                setAsking(false);
                manualButton.current?.focus();
              }}
            >
              取消
            </Button>
          </div>
        </form>
      ) : null}
    </Card>
  );
}

function Row({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail?: string;
}): JSX.Element {
  return (
    <div className="row">
      <span className="row__text">
        <span className="row__label">{label}</span>
        {detail === undefined ? null : <span className="row__desc">{detail}</span>}
      </span>
      <span className="row__value">{value}</span>
    </div>
  );
}

/* ---------------------------------------------------------------- 服务模型 */

export function ModelCard({ companion }: { companion: CompanionView }): JSX.Element {
  const state = companion.state;
  const [open, setOpen] = useState(false);
  const connectionId = state?.connectionId ?? null;
  const view = state?.snapshot?.model ?? null;

  /**
   * 表单只做保存与测试；写密钥在桌面端恒被拒绝，所以没有密钥输入。
   * 每个动作都带发起时的 connectionId，换代之后的回执由 transport 侧丢弃。
   */
  const transport = createReadOnlyModelTransport({
    saveModel: (command: CompanionModelSaveCommand) => companion.saveModel(command),
    testModel: (command: CompanionModelTestCommand) => companion.testModel(command),
  });

  if (state === null || view === null) {
    return (
      <Card title="文字模型" id="model-connection-card" testId="model-connection-card">
        <p className="row__value" data-testid="model-summary" role="status">
          {state?.phase === 'live'
            ? 'Agent 尚未提供模型网关配置。'
            : '连接 Agent 后可读取模型网关配置。'}
        </p>
      </Card>
    );
  }

  const applied = view.applied;
  const connector = view.connectors.find((item) => item.id === view.desired.connectorId);
  const appliedConnector = view.connectors.find((item) => item.id === applied?.connectorId);
  const summary =
    state.phase !== 'live'
      ? 'Agent 当前未连接。以下是上次读取的配置。'
      : applied === null
        ? view.desired.mode === 'scripted'
          ? '脚本回复'
          : '模型模式已选，连接未就绪'
        : !view.enabled
          ? '连接就绪，未启用'
          : state.snapshot?.agent.status === 'unavailable'
            ? '模型不可用'
            : `模型回复 · ${appliedConnector?.label ?? applied.connectorId}`;

  return (
    <Card
      title="文字模型"
      id="model-connection-card"
      testId="model-connection-card"
      action={
        <Button
          size="small"
          icon={<Icon name="sliders" />}
          data-testid="model-open"
          onClick={() => setOpen(true)}
        >
          配置网关
        </Button>
      }
    >
      <p className="row__value" data-testid="model-summary">
        {summary}
      </p>
      {connector === undefined ? null : (
        <div className="rows rows--tight">
          <Row label="网关" value={connector.label} />
          {connector.settings === null ? null : (
            <Row label="接口地址" value={connector.settings.baseUrl || '未填写'} />
          )}
          <Row label="模型" value={connector.settings?.model || connector.model || '未指定'} />
          {connector.settings === null ? null : (
            <Row
              label="鉴权方式"
              value={
                connector.settings.authMode === 'local-client-id'
                  ? '本机标识（免 Key）'
                  : '网关密钥'
              }
              detail={
                connector.settings.authMode === 'local-client-id'
                  ? '适用于与 Agent 同机运行且支持本机标识的 Magpie 网关。'
                  : '在 Agent 运行端设置网关发放的 Key。'
              }
            />
          )}
        </div>
      )}
      {isLiveLocalAgent(state) && magpieConnector(view) && (
        <MagpieModelPicker key={connectionId} companion={companion} />
      )}
      {open ? (
        <ModelDialog
          key={connectionId ?? 'no-connection'}
          open={open}
          view={view}
          live={state.phase === 'live'}
          agentStatus={state.snapshot?.agent.status ?? null}
          transport={transport}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </Card>
  );
}

/* -------------------------------------------------------------------- 桌宠 */

const POSES = [
  { pose: 'idle', glyph: '○', label: '预览待机' },
  { pose: 'listening', glyph: '◉', label: '预览聆听' },
  { pose: 'replying', glyph: '↗', label: '预览回应' },
] as const;

export function PetCard({
  companion,
  presentation,
  notify,
}: {
  companion: CompanionView;
  presentation: LocalPresentationView;
  notify: StartPageProps['notify'];
}): JSX.Element {
  const preferences = presentation.snapshot?.preferences ?? null;
  const palette = preferences?.palette ?? 'morning';
  const colors = PET_PALETTES[palette];
  const figure = preferences?.figure ?? 'minimal';
  const size = preferences?.size ?? 'normal';
  const state = companion.state;
  const live = state === null ? 'idle' : petStateOf(state);
  const [pose, setPose] = useState<string | null>(null);
  const [night, setNight] = useState(false);
  const { expression, sceneRef, poke } = usePokeableAvatar(undefined);
  const desktop = presentation.snapshot?.desktop ?? null;

  const save = async (patch: Parameters<LocalPresentationView['save']>[0], label: string) => {
    const ok = await presentation.save(patch);
    if (!ok) notify(`${label}没有保存。`, 'danger');
  };

  return (
    <Card title="桌宠" id="start-pet-card" testId="start-pet-card">
      {presentation.available ? null : (
        <p role="alert">
          <Status tone="warn">这台机器没有本地外观通道，下面的开关不会生效。</Status>
        </p>
      )}
      <div
        ref={sceneRef}
        className="stage stage--wide"
        role="region"
        aria-label="桌宠预览"
        data-palette={palette}
        data-scene-dark={night ? 'true' : 'false'}
        {...(pose === null ? {} : { 'data-preview-pose': pose })}
        data-testid="start-pet"
        style={
          {
            '--pet-body-top': colors.top,
            '--pet-body-bottom': colors.bottom,
            '--pet-face': colors.face,
            '--halo': colors.halo,
          } as CSSProperties
        }
      >
        <button
          type="button"
          className="stage-theme"
          aria-label="切换预览场景明暗"
          aria-pressed={night}
          onClick={() => setNight((now) => !now)}
        >
          <Icon name={night ? 'moon' : 'sun'} size={16} />
        </button>
        <button
          type="button"
          className="stage__pet"
          data-size={size}
          data-figure={figure}
          aria-label="戳它一下"
          data-testid="pet-poke"
          onClick={poke}
        >
          <PetAvatar
            state={live}
            expression={expression}
            figure={figure}
            name={state?.snapshot?.agent.name ?? null}
          />
        </button>
        <span className="stage__ground" aria-hidden="true" />
        <div className="stage-toolbar" role="group" aria-label="预览状态">
          {POSES.map((option) => (
            <button
              key={option.pose}
              type="button"
              className="stage-tool"
              aria-label={option.label}
              aria-pressed={pose === option.pose}
              onClick={() => setPose((now) => (now === option.pose ? null : option.pose))}
            >
              {option.glyph}
            </button>
          ))}
        </div>
      </div>

      <div className="preview-window-actions">
        <Button
          variant="ghost"
          busy={presentation.saving}
          disabled={!presentation.available || desktop?.shown === false}
          icon={<Icon name="eye-off" />}
          data-testid="pet-hide"
          onClick={() => void save({ visible: false }, '在桌面隐藏')}
        >
          在桌面隐藏
        </Button>
        <Button
          variant="ghost"
          busy={presentation.saving}
          disabled={!presentation.available || desktop?.shown === true}
          icon={<Icon name="eye" />}
          data-testid="pet-show"
          onClick={() => void save({ visible: true }, '在桌面显示')}
        >
          在桌面显示
        </Button>
        <span className="row__value" role="status">
          {desktop === null ? '桌面状态未读取' : desktop.shown ? '正在桌面显示' : '当前隐藏'}
        </span>
      </div>

      {presentation.notice === null ? null : (
        <p className="field__error" role="alert">
          {presentation.notice}
        </p>
      )}

      <div className="rows">
        <SwitchRow
          label="允许拖动"
          checked={preferences?.draggable ?? true}
          disabled={!presentation.available || presentation.saving}
          testId="pref-draggable"
          onChange={(next) => void save({ draggable: next }, '允许拖动')}
        />
        <SwitchRow
          label="减少动画"
          checked={preferences?.reducedMotion ?? false}
          disabled={!presentation.available || presentation.saving}
          testId="pref-reduced-motion"
          onChange={(next) => void save({ reducedMotion: next }, '减少动画')}
        />
      </div>
    </Card>
  );
}

function SwitchRow({
  label,
  checked,
  disabled,
  testId,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  testId: string;
  onChange: (next: boolean) => void;
}): JSX.Element {
  return (
    <label className="row">
      <span className="row__text">
        <span className="row__label">{label}</span>
      </span>
      <span className="switch">
        <input
          type="checkbox"
          role="switch"
          data-testid={testId}
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <i aria-hidden="true" />
      </span>
    </label>
  );
}
