import { isOneBotId, type QQSetupAccount, type QQSetupState } from '@pet/contracts';
import { useState, type JSX } from 'react';
import { QQ_CLIENT_CHOICES, QQ_CLIENT_LABELS, type QQSetupView } from './use-qq-setup.js';
import './qq-setup.css';

type Source = NonNullable<QQSetupState['source']>;

function AccountQuestion({
  setup,
  source,
  revision,
}: {
  setup: QQSetupView;
  source: Source;
  revision: number;
}): JSX.Element {
  const [draft, setDraft] = useState<QQSetupAccount | null>(null);
  const account = draft?.accountId ?? source.accountId;
  const stale =
    draft !== null &&
    (draft.hostId !== source.hostId ||
      draft.bootId !== source.bootId ||
      draft.expectedConfigRevision !== source.configRevision ||
      draft.expectedProgressRevision !== revision);
  async function save() {
    if (!draft || stale || !isOneBotId(account)) return;
    const actual = await setup.run((api) => api.saveAccount(draft));
    if (
      actual?.progressRevision === revision &&
      actual.source?.hostId === draft.hostId &&
      actual.source.bootId === draft.bootId &&
      actual.source.accountId === draft.accountId
    )
      setDraft(null);
  }
  return (
    <form
      className="qq-setup__account"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label>
        机器人的 QQ 号是多少？
        <input
          value={account}
          inputMode="numeric"
          autoComplete="off"
          disabled={setup.busy || stale}
          onChange={(event) => {
            const baseline = draft ?? {
              hostId: source.hostId,
              bootId: source.bootId,
              expectedConfigRevision: source.configRevision,
              expectedProgressRevision: revision,
            };
            setDraft({ ...baseline, accountId: event.currentTarget.value });
          }}
        />
      </label>
      {stale ? (
        <>
          <p role="status">本机配置已变更。当前保存的是 {source.accountId || '空账号'}。</p>
          <button type="button" onClick={() => setDraft(null)}>
            采用当前配置
          </button>
        </>
      ) : (
        <>
          {draft && !isOneBotId(account) ? <p role="status">请填写有效的数字 QQ 号。</p> : null}
          <button
            type="submit"
            disabled={!draft || !isOneBotId(account) || setup.busy || !!setup.readError}
          >
            保存账号
          </button>
        </>
      )}
    </form>
  );
}

export function QQSetupSteps({
  setup,
  onDismiss,
}: {
  setup: QQSetupView;
  onDismiss: () => void;
}): JSX.Element {
  const { state, busy, error, readError, progress } = setup;
  const [choosingAt, setChoosingAt] = useState<number | null>(null);
  const [openError, setOpenError] = useState(false);
  const blocked = busy || !!readError;
  async function openSettings() {
    try {
      setOpenError(!(await window.petSettings?.open({ view: 'plugins' }))?.ok);
    } catch {
      setOpenError(true);
    }
  }
  const choosing = state && (state.selection === null || choosingAt === state.progressRevision);
  return (
    <div className="qq-setup" data-testid="qq-setup" aria-busy={busy}>
      {state?.installed ? (
        <>
          {state.deferred ? (
            <>
              <p>
                上次停在
                {state.selection
                  ? ` ${QQ_CLIENT_LABELS[state.selection]} 的接入配置`
                  : '选择 QQ 客户端'}
                。
              </p>
              <button
                type="button"
                disabled={blocked}
                onClick={() => void progress(state.selection)}
              >
                继续接入
              </button>
            </>
          ) : choosing || state.selection === null ? (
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
          ) : (
            <>
              <div className="qq-setup__heading">
                <strong>{QQ_CLIENT_LABELS[state.selection]}</strong>
                <button
                  className="qq-setup__link"
                  type="button"
                  disabled={blocked}
                  onClick={() => setChoosingAt(state.progressRevision)}
                >
                  更换客户端
                </button>
              </div>
              {state.source ? (
                <AccountQuestion
                  setup={setup}
                  source={state.source}
                  revision={state.progressRevision}
                />
              ) : (
                <p>请在「设置 → 插件 → QQ」启动本机 QQ 接入，再填写机器人的 QQ 号。</p>
              )}
            </>
          )}
        </>
      ) : (
        <p>
          {state
            ? '本机未检测到 OneBot 插件。'
            : readError
              ? '暂时无法取得接入进度。'
              : '正在读取接入进度…'}
        </p>
      )}
      {error ? (
        <p role="alert">
          {error}{' '}
          <button type="button" className="qq-setup__link" onClick={() => void setup.refresh()}>
            重新读取
          </button>
        </p>
      ) : null}
      {openError ? <p role="alert">未能打开插件设置。请从桌宠菜单进入“设置 → 插件”。</p> : null}
      <div className="qq-setup__actions qq-setup__foot">
        <button type="button" className="qq-setup__link" onClick={() => void openSettings()}>
          前往插件设置
        </button>
        {state?.installed && !state.deferred ? (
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
        ) : (
          <button type="button" className="qq-setup__link" onClick={onDismiss}>
            收起
          </button>
        )}
      </div>
    </div>
  );
}
