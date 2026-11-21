import { isOneBotId, type QQSetupAccount, type QQSetupState } from '@pet/contracts';
import { useId, useState, type JSX } from 'react';
import { canStartHost, hostLabel, nativeLabel } from '../console/local-host/local-host-view.js';
import { OfficialQQSettings } from './official-qq-settings.js';
import {
  QQ_CLIENT_CHOICES,
  QQ_CLIENT_HINT,
  QQ_CLIENT_LABELS,
  useQQManagementAddress,
  type QQSetupView,
} from './use-qq-setup.js';
import './qq-setup.css';

type Source = NonNullable<QQSetupState['source']>;

function ClientQuestions({
  setup,
  source,
  state,
  onDone,
}: {
  setup: QQSetupView;
  source: Source;
  state: QQSetupState;
  onDone(): void;
}): JSX.Element {
  const [question, setQuestion] = useState<'account' | 'address' | 'summary'>(
    source.accountId ? 'summary' : 'account',
  );
  const [draft, setDraft] = useState<QQSetupAccount | null>(null);
  const address = useQQManagementAddress(setup);
  const hintId = useId();
  const blocked = setup.busy || !!setup.readError;
  const account = draft?.accountId ?? source.accountId;
  const stale =
    draft !== null &&
    (draft.hostId !== source.hostId ||
      draft.bootId !== source.bootId ||
      draft.expectedConfigRevision !== source.configRevision ||
      draft.expectedProgressRevision !== state.progressRevision);
  async function saveAccount() {
    if (!draft || stale || blocked || !isOneBotId(account)) return;
    const firstAccount = !source.accountId;
    const actual = await setup.run((api) => api.saveAccount(draft), '未能保存 QQ 号。');
    if (
      actual?.progressRevision !== draft.expectedProgressRevision ||
      actual.source?.hostId !== draft.hostId ||
      actual.source.bootId !== draft.bootId ||
      actual.source.accountId !== draft.accountId
    )
      return;
    setDraft(null);
    setQuestion(firstAccount && !actual.managementUrl ? 'address' : 'summary');
  }
  if (question === 'account' || !source.accountId) {
    const invalid = !!draft && !isOneBotId(account);
    return (
      <form
        className="qq-setup__answer"
        onSubmit={(event) => {
          event.preventDefault();
          void saveAccount();
        }}
      >
        <label>
          机器人的 QQ 号是多少？
          <input
            value={account}
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            readOnly={blocked || stale}
            aria-invalid={invalid || undefined}
            aria-describedby={stale || invalid ? hintId : undefined}
            onChange={(event) =>
              setDraft({
                ...(draft ?? {
                  hostId: source.hostId,
                  bootId: source.bootId,
                  expectedConfigRevision: source.configRevision,
                  expectedProgressRevision: state.progressRevision,
                }),
                accountId: event.currentTarget.value,
              })
            }
          />
        </label>
        {stale && !setup.busy ? (
          <p id={hintId} role="status">
            本机配置已变更。当前保存的是 {source.accountId || '空账号'}。
          </p>
        ) : invalid ? (
          <p id={hintId} role="status">
            请填写有效的数字 QQ 号。
          </p>
        ) : null}
        <div className="qq-setup__actions">
          {stale && !setup.busy ? (
            <button type="button" disabled={blocked} onClick={() => setDraft(null)}>
              采用当前配置
            </button>
          ) : (
            <button
              type="submit"
              className="qq-setup__primary"
              disabled={blocked || !draft || invalid}
            >
              保存账号
            </button>
          )}
          {source.accountId ? (
            <button
              type="button"
              className="qq-setup__link"
              disabled={blocked}
              onClick={() => {
                setDraft(null);
                setQuestion('summary');
              }}
            >
              返回
            </button>
          ) : null}
        </div>
      </form>
    );
  }
  if (question === 'address') {
    return (
      <form
        key="address"
        className="qq-setup__answer"
        onSubmit={async (event) => {
          event.preventDefault();
          if (await address.save()) setQuestion('summary');
        }}
      >
        <p className="qq-setup__note">QQ 号 {source.accountId} 已保存。</p>
        <label>
          管理页地址（选填）
          <input
            autoFocus
            value={address.value}
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="http://…"
            readOnly={blocked || address.stale}
            aria-describedby={hintId}
            aria-invalid={address.invalid || undefined}
            onChange={(event) => address.edit(event.currentTarget.value)}
          />
        </label>
        <p className="qq-setup__note" id={hintId} role="status">
          {address.stale
            ? '地址已在别处变更，请载入已保存地址。'
            : address.invalid
              ? '请填写 HTTP 或 HTTPS 地址，省略账号、密码、查询参数和片段。'
              : '有客户端管理页时可以填在这里，也可以跳过。'}
        </p>
        <div className="qq-setup__actions">
          {address.stale ? (
            <button type="button" disabled={blocked} onClick={address.reset}>
              载入已保存地址
            </button>
          ) : (
            <button
              type="submit"
              className="qq-setup__primary"
              disabled={blocked || !address.dirty || address.invalid}
            >
              保存地址
            </button>
          )}
          <button
            type="button"
            className="qq-setup__link"
            disabled={blocked}
            onClick={() => {
              address.reset();
              setQuestion('summary');
            }}
          >
            {address.dirty ? '放弃本次输入' : state.managementUrl ? '返回' : '跳过'}
          </button>
        </div>
      </form>
    );
  }
  return (
    <>
      <p className="qq-setup__question" role="status">
        基础设置已保存
      </p>
      <p>
        机器人 QQ 号 {source.accountId}
        <br />
        OneBot {nativeLabel(source.phase)}
      </p>
      {source.reverseUrl ? (
        <p className="qq-setup__note">反向 WebSocket 地址 {source.reverseUrl}</p>
      ) : null}
      {state.managementUrl ? <p className="qq-setup__note">管理页 {state.managementUrl}</p> : null}
      <div className="qq-setup__actions">
        <button type="button" className="qq-setup__primary" autoFocus onClick={onDone}>
          完成
        </button>
        {state.managementUrl ? (
          <button type="button" disabled={blocked} onClick={() => void address.open()}>
            打开客户端管理页
          </button>
        ) : null}
        <button
          type="button"
          className="qq-setup__link"
          disabled={blocked}
          onClick={() => setQuestion('account')}
        >
          修改账号
        </button>
        <button
          type="button"
          className="qq-setup__link"
          disabled={blocked}
          onClick={() => setQuestion('address')}
        >
          {state.managementUrl ? '修改管理页地址' : '填写管理页地址'}
        </button>
      </div>
    </>
  );
}

export function QQSetupSteps({
  setup,
  onDismiss,
}: {
  setup: QQSetupView;
  onDismiss(): void;
}): JSX.Element {
  const { state, busy, error, readError, progress } = setup;
  const [choosingAt, setChoosingAt] = useState<number | null>(null);
  const blocked = busy || !!readError;
  const official = state?.selection === 'official';
  const configured = official ? state.officialSource?.desiredEnabled : state?.source?.accountId;
  let body: JSX.Element;
  if (!state?.installed) {
    body = (
      <p role="status">
        {state
          ? '本机未检测到 QQ 接入插件。'
          : readError
            ? '暂时无法取得接入进度。'
            : '正在读取接入进度…'}
      </p>
    );
  } else if (state.deferred) {
    body = (
      <>
        <p>
          上次停在
          {state.selection ? ` ${QQ_CLIENT_LABELS[state.selection]} 的接入配置` : '选择 QQ 客户端'}
          。
        </p>
        <button type="button" disabled={blocked} onClick={() => void progress(state.selection)}>
          继续接入
        </button>
      </>
    );
  } else if (state.selection === null || choosingAt === state.progressRevision) {
    body = (
      <>
        <p className="qq-setup__question">想用哪个客户端接入 QQ？</p>
        <div className="qq-setup__actions">
          {QQ_CLIENT_CHOICES.map((choice) => (
            <button
              type="button"
              key={choice}
              disabled={blocked}
              onClick={async () => {
                if (await progress(choice)) setChoosingAt(null);
              }}
            >
              {QQ_CLIENT_LABELS[choice]}
            </button>
          ))}
        </div>
      </>
    );
  } else {
    const phase = state.hostPhase;
    const canStart = canStartHost({ phase });
    body = (
      <>
        <div className="qq-setup__heading">
          <strong>{QQ_CLIENT_LABELS[state.selection]}</strong>
          <button
            type="button"
            className="qq-setup__link"
            disabled={blocked}
            onClick={() => setChoosingAt(state.progressRevision)}
          >
            更换客户端
          </button>
        </div>
        {official && state.officialSource ? (
          <OfficialQQSettings
            setup={setup}
            official={state.officialSource}
            progressRevision={state.progressRevision}
            onDone={onDismiss}
          />
        ) : official && !state.officialInstalled ? (
          <p role="status">本机未安装官方 QQ 机器人插件。</p>
        ) : !official && state.source ? (
          <ClientQuestions setup={setup} state={state} source={state.source} onDone={onDismiss} />
        ) : (
          <>
            <p role="status">
              {canStart
                ? official
                  ? '启动本机 QQ 接入后，就能在这里配置官方机器人。'
                  : '启动本机 QQ 接入后，就能在这里填写机器人账号。'
                : official && phase === 'running'
                  ? '本机宿主未提供官方机器人配置。'
                  : `本机接入${hostLabel({ phase })}。`}
            </p>
            {state.selection !== 'existing' ? (
              <p className="qq-setup__note">{QQ_CLIENT_HINT[state.selection]}</p>
            ) : null}
            <button
              type="button"
              className="qq-setup__primary"
              disabled={blocked || !canStart}
              onClick={() =>
                void setup.run(
                  (api) => api.prepare({ expectedRevision: state.progressRevision }),
                  '未能启动本机 QQ 接入。',
                )
              }
            >
              {busy || phase === 'starting' ? '正在启动…' : '启动本机接入'}
            </button>
          </>
        )}
      </>
    );
  }
  return (
    <div className="qq-setup" data-testid="qq-setup" aria-busy={busy}>
      {body}
      {error ? (
        <p role="alert">
          {error}{' '}
          <button
            type="button"
            className="qq-setup__link"
            disabled={busy}
            onClick={() => void setup.refresh()}
          >
            重新读取
          </button>
        </p>
      ) : null}
      {state?.installed && !state.deferred && !configured ? (
        <button
          type="button"
          className="qq-setup__link"
          disabled={blocked}
          onClick={async () => {
            if ((await progress(state.selection, true))?.deferred) onDismiss();
          }}
        >
          稍后再说
        </button>
      ) : !configured || state?.deferred ? (
        <button type="button" className="qq-setup__link" onClick={onDismiss}>
          收起
        </button>
      ) : null}
    </div>
  );
}
