import {
  errorMessage,
  isQQExternalId,
  type LocalHostSourceReview,
  type QQSetupOfficialCommand,
  type QQSetupOfficialDraft,
  type QQSetupOfficialSource,
  type QQSetupOfficialTarget,
} from '@pet/contracts';
import { useState, type JSX } from 'react';
import { nativeLabel } from '../console/local-host/local-host-view.js';
import type { QQSetupView } from './use-qq-setup.js';
import './qq-setup.css';

interface OfficialQQSettingsProps {
  setup: QQSetupView;
  official: QQSetupOfficialSource;
  progressRevision: number;
  onDone?: () => void;
}

export function OfficialQQSettings(props: OfficialQQSettingsProps): JSX.Element {
  const { hostId, bootId } = props.official;
  return (
    <OfficialQQForm key={JSON.stringify([hostId, bootId, props.progressRevision])} {...props} />
  );
}

function OfficialQQForm({
  setup,
  official,
  progressRevision,
  onDone,
}: OfficialQQSettingsProps): JSX.Element {
  const [editing, setEditing] = useState<'app-id' | 'secret' | null>(null);
  const [appIdDraft, setAppIdDraft] = useState<{ value: string; revision: number } | null>(null);
  const [review, setReview] = useState<LocalHostSourceReview | null>(null);
  const blocked = setup.busy || !!setup.readError;
  const target: QQSetupOfficialTarget = {
    hostId: official.hostId,
    bootId: official.bootId,
    expectedProgressRevision: progressRevision,
  };
  const credentialTarget: QQSetupOfficialDraft = {
    ...target,
    expectedConfigRevision: official.configRevision,
    expectedCredentialVersion: official.credential.version,
  };
  const appId = appIdDraft?.value ?? official.appId;
  const staleAppId = appIdDraft !== null && appIdDraft.revision !== official.configRevision;
  const canSaveAppId =
    appIdDraft !== null &&
    !staleAppId &&
    isQQExternalId(appId.trim()) &&
    appId.trim() !== official.appId;
  const showAppId = !official.appId || editing === 'app-id';
  const showSecret = !showAppId && (!official.credential.available || editing === 'secret');
  const allowed = !!review?.trusted && !review.blocked && review.preset !== 'deny';

  async function run(command: QQSetupOfficialCommand, failure: string) {
    return setup.run((api) => api.manageOfficial(command), failure);
  }

  async function saveAppId() {
    if (blocked || !canSaveAppId) return;
    const actual = await run(
      {
        ...target,
        kind: 'save-app-id',
        expectedConfigRevision: appIdDraft.revision,
        appId: appId.trim(),
      },
      '未能保存 AppID。',
    );
    if (actual?.officialSource?.appId === appId.trim()) {
      setAppIdDraft(null);
      setEditing(null);
    }
  }

  function reviewPermission(kind?: 'trust' | 'allow') {
    const command = kind &&
      review && {
        ...target,
        kind,
        expectedDigest: review.digest,
        expectedPermissionEpoch: review.permissionEpoch,
      };
    setReview(null);
    void setup.run(async (api) => {
      if (command) {
        const applied = await api.manageOfficial(command);
        if (!applied.ok) return applied;
      }
      const actual = await api.reviewOfficial(target);
      if (!actual.ok) return actual;
      setReview(actual.value);
      return { ok: true, value: null };
    }, '未能确认插件权限。');
  }

  function setEnabled(enabled: boolean) {
    void run(
      {
        ...credentialTarget,
        kind: 'set-enabled',
        expectedControlRevision: official.controlRevision,
        enabled,
      },
      enabled ? '未能启用官方机器人。' : '未能停用官方机器人。',
    );
  }

  function cancelAppId() {
    setAppIdDraft(null);
    setEditing(null);
  }

  return (
    <div className="qq-setup">
      <p role="status">
        {official.appId ? `AppID ${official.appId} · ` : ''}
        {nativeLabel(official.phase)}
      </p>
      {official.error ? (
        <p role="alert">
          {official.error.code === 'auth-failed'
            ? '认证失败，请核对 AppID 和 AppSecret。'
            : errorMessage(official.error)}
        </p>
      ) : null}
      {showAppId ? (
        <form
          className="qq-setup__answer"
          onSubmit={(event) => {
            event.preventDefault();
            void saveAppId();
          }}
        >
          <label>
            AppID
            <input
              value={appId}
              autoComplete="off"
              spellCheck={false}
              readOnly={blocked || staleAppId}
              onChange={(event) =>
                setAppIdDraft({
                  value: event.currentTarget.value,
                  revision: appIdDraft?.revision ?? official.configRevision,
                })
              }
            />
          </label>
          {staleAppId && !setup.busy ? <p role="status">AppID 已在别处变更。</p> : null}
          <div className="qq-setup__actions">
            {staleAppId && !setup.busy ? (
              <button type="button" disabled={blocked} onClick={() => setAppIdDraft(null)}>
                采用当前配置
              </button>
            ) : (
              <button type="submit" disabled={blocked || !canSaveAppId}>
                保存 AppID
              </button>
            )}
            {official.appId ? (
              <button type="button" disabled={blocked} onClick={cancelAppId}>
                取消
              </button>
            ) : null}
          </div>
        </form>
      ) : showSecret ? (
        <OfficialQQSecret
          key={JSON.stringify([official.configRevision, official.credential.version])}
          blocked={blocked || !official.credential.writable}
          save={async (value) => {
            const actual = await run(
              { ...credentialTarget, kind: 'set-secret', value },
              '未能保存 AppSecret。',
            );
            if (actual?.officialSource?.credential.available) setEditing(null);
          }}
          onCancel={editing === 'secret' ? () => setEditing(null) : undefined}
        />
      ) : null}
      {!showAppId && !showSecret && review ? (
        <p role="status">
          插件摘要 {review.digest.slice(0, 16)}… · {review.trusted ? '已信任' : '未信任'} ·{' '}
          {allowed ? '连接已允许' : '连接未允许'}
        </p>
      ) : null}
      {!showAppId ? (
        <div className="qq-setup__actions">
          <button
            type="button"
            className="qq-setup__link"
            disabled={blocked}
            onClick={() => setEditing('app-id')}
          >
            修改 AppID
          </button>
          {!showSecret && official.credential.writable ? (
            <button
              type="button"
              className="qq-setup__link"
              disabled={blocked}
              onClick={() => setEditing('secret')}
            >
              修改 AppSecret
            </button>
          ) : null}
          {!showSecret && !review ? (
            <button type="button" disabled={blocked} onClick={() => reviewPermission()}>
              查看插件权限
            </button>
          ) : !showSecret && !review?.trusted ? (
            <button type="button" disabled={blocked} onClick={() => reviewPermission('trust')}>
              信任此插件
            </button>
          ) : !showSecret && !allowed ? (
            <button type="button" disabled={blocked} onClick={() => reviewPermission('allow')}>
              允许连接
            </button>
          ) : null}
          {!showSecret && !official.desiredEnabled && allowed ? (
            <button type="button" disabled={blocked} onClick={() => setEnabled(true)}>
              启用
            </button>
          ) : null}
          {official.desiredEnabled ? (
            <button type="button" disabled={blocked} onClick={() => setEnabled(false)}>
              停用
            </button>
          ) : null}
          {onDone && official.credential.available && !showSecret ? (
            <button type="button" className="qq-setup__primary" disabled={blocked} onClick={onDone}>
              完成
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function OfficialQQSecret({
  blocked,
  save,
  onCancel,
}: {
  blocked: boolean;
  save(value: string): Promise<void>;
  onCancel: (() => void) | undefined;
}): JSX.Element {
  const [value, setValue] = useState('');
  return (
    <form
      className="qq-setup__answer"
      onSubmit={(event) => {
        event.preventDefault();
        if (blocked || !value) return;
        setValue('');
        void save(value);
      }}
    >
      <label>
        AppSecret（临时）
        <input
          type="password"
          value={value}
          autoComplete="off"
          spellCheck={false}
          readOnly={blocked}
          onChange={(event) => setValue(event.currentTarget.value)}
        />
      </label>
      <p className="qq-setup__note">本机 QQ 接入重启后需要重新填写。</p>
      <div className="qq-setup__actions">
        <button type="submit" disabled={blocked || !value}>
          保存并继续
        </button>
        {onCancel ? (
          <button type="button" disabled={blocked} onClick={onCancel}>
            取消
          </button>
        ) : null}
      </div>
    </form>
  );
}
