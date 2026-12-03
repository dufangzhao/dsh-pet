/**
 * 人格页：服务里那个助手的身份、人格与记忆。
 *
 * 连上就自动读取，不等用户先点一次按钮；修订号与当前快照不符时保留已读到的正文
 * 并标成 stale，同时自动重读一次。气泡字号、速度、发光、双击与状态气泡这些本地呈现
 * 已经搬到「习惯」与「桌宠」两页，这里只专注 Agent 的人格与记忆。
 */
import {
  COMPANION_DEFAULT_NAME,
  COMPANION_DEFAULT_PERSONA,
  errorMessage,
  type CompanionMemoryForgetCommand,
  type CompanionMemoryUpsertCommand,
  type CompanionMemoryView,
  type CompanionProfileSaveCommand,
  type CompanionProfileView,
  type Result,
} from '@pet/contracts';
import { PersonaMemory } from '@pet/text-client/persona-memory-ui';
import '@pet/text-client/persona-memory.css';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
} from 'react';

import type { CompanionView } from '../../shared/use-companion.js';
import { clockTime, companionTargetKey, connectionView } from '../../shared/companion-state.js';

export interface PersonaPageProps {
  companion: CompanionView;
  notify: (message: string, tone: 'ok' | 'danger') => void;
}

/** 共享组件「重置为默认」填回去的那一份；与服务端内置默认同源。 */
const DEFAULT_PROFILE = { name: COMPANION_DEFAULT_NAME, persona: COMPANION_DEFAULT_PERSONA };

export function PersonaPage(props: PersonaPageProps): JSX.Element {
  const targetKey = companionTargetKey(props.companion.state);
  return <PersonaTarget key={targetKey} {...props} targetKey={targetKey} />;
}

function PersonaTarget({
  companion,
  notify,
  targetKey,
}: PersonaPageProps & { targetKey: string | null }): JSX.Element {
  const state = companion.state;
  const snapshot = state?.snapshot ?? null;
  const agentId = snapshot?.agent.id;
  const canRead = targetKey !== null && state?.phase === 'live';
  const [profile, setProfile] = useState<CompanionProfileView | null>(null);
  const [memory, setMemory] = useState<CompanionMemoryView | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  /** 首帧就连上时先按「读取中」画，别闪一帧「服务未提供人格」。 */
  const [loadingProfile, setLoadingProfile] = useState(canRead);
  const generation = useRef(0);
  const autoLoaded = useRef(false);
  const autoReloadedAt = useRef<number | null>(null);

  useLayoutEffect(
    () => () => {
      generation.current += 1;
      autoLoaded.current = false;
      autoReloadedAt.current = null;
    },
    [],
  );

  /**
   * 共享组件要的五件事，全部转到这个窗口已有的 bridge 上。
   * 结构式声明：组件不认识 CompanionView，只认识这五个方法。
   */
  const transport = useMemo(
    () => ({
      readProfile: (): Promise<Result<CompanionProfileView>> => companion.readProfile(),
      saveProfile: (command: CompanionProfileSaveCommand) => companion.saveProfile(command),
      readMemory: (): Promise<Result<CompanionMemoryView>> => companion.readMemory(),
      upsertFact: (command: CompanionMemoryUpsertCommand) => companion.upsertFact(command),
      forgetFact: (command: CompanionMemoryForgetCommand) => companion.forgetFact(command),
    }),
    [companion],
  );

  /**
   * 记忆视图由**快照**派生：它是唯一 owner，SSE 新到的 facts/application 必须能显示。
   * 显式读取只用于表单的 read/rebase，不能变成一层永远压住快照的缓存。
   * 只有当快照还没有 memory metadata、而显式读取拿到了完整视图时才用它。
   */
  const memoryView = useMemo<CompanionMemoryView | null>(() => {
    if (snapshot !== null && snapshot.memory !== undefined)
      return { ...snapshot.memory, agentId: snapshot.agent.id, facts: snapshot.facts };
    return memory;
  }, [memory, snapshot]);

  const load = useCallback(async (): Promise<void> => {
    if (!canRead) return;
    const started = ++generation.current;
    setFailure(null);
    setLoadingProfile(true);
    const [profileResult, memoryResult] = await Promise.all([
      companion.readProfile(),
      companion.readMemory(),
    ]);
    if (generation.current !== started) return;
    setLoadingProfile(false);
    if (profileResult.ok) {
      if (profileResult.value.agentId === agentId) setProfile(profileResult.value);
      else setFailure('人格属于另一位 Agent，请重新读取。');
    } else if (profileResult.error.code === 'conflict')
      setFailure('人格在别处刚改过，这一版对不上；等下一次刷新后再看。');
    else setFailure(`人格没有读出来：${errorMessage(profileResult.error)}`);
    // 记忆读不出来不算致命：快照里那份 metadata 仍然可以渲染。
    if (memoryResult.ok && memoryResult.value.agentId === agentId) setMemory(memoryResult.value);
  }, [agentId, canRead, companion]);

  /**
   * 服务端 profileRevision 变了：这份正文不再是当前值。
   *
   * 但**不能置空**——置空会让组件以为这个 feature 不支持（只读/不可编辑），
   * 外部改动提示也一起消失。保留已读到的正文并标成 stale，同时自动重读一次；
   * 重读失败也留着旧正文，由用户决定。
   */
  const canonicalProfileRevision = snapshot?.agent.profileRevision ?? null;
  const profileReadAt = profile?.revision ?? null;
  const profileStale =
    canonicalProfileRevision !== null &&
    profileReadAt !== null &&
    profileReadAt !== canonicalProfileRevision;

  useEffect(() => {
    if (!canRead) {
      autoLoaded.current = false;
      autoReloadedAt.current = null;
      return;
    }
    if (!autoLoaded.current) {
      autoLoaded.current = true;
      if (profileStale) autoReloadedAt.current = canonicalProfileRevision;
      void load();
      return;
    }
    if (loadingProfile || !profileStale || autoReloadedAt.current === canonicalProfileRevision)
      return;
    autoReloadedAt.current = canonicalProfileRevision;
    void load();
  }, [canRead, canonicalProfileRevision, load, loadingProfile, profileStale]);

  const connection = state === null ? null : connectionView(state);

  return (
    <article className="card persona-card" data-testid="persona-card">
      {/*
        页 H1 已经是「人格」，卡片不再重复一次标题；顶部只留一枚克制的同步胶囊。
        断开时不写「已同步」：那一刻的时间只说明上一次确认过什么。
      */}
      <div className="persona-sync">
        {snapshot === null ? (
          <span className="persona-sync__pill" role="status">
            {connection === null ? '正在读取连接状态…' : '还没有连上服务。'}
          </span>
        ) : state?.confirmedAt == null ? (
          <span className="persona-sync__pill">尚未确认</span>
        ) : (
          <span className="persona-sync__pill" data-tone={state.phase === 'live' ? 'ok' : 'warn'}>
            {`${state.phase === 'live' ? '已同步' : '上次确认'} · ${clockTime(state.confirmedAt)}`}
          </span>
        )}
      </div>

      {failure === null ? null : (
        <p className="field__error" role="alert" data-testid="persona-error">
          {failure}
        </p>
      )}

      {/* 人格与记忆：编辑规则全在共享的 memory-form 里，这里只做 bridge 适配。 */}
      <PersonaMemory
        key={targetKey}
        transport={transport}
        live={state !== null && state.phase === 'live'}
        agentStatus={snapshot?.agent.status ?? null}
        profile={profile}
        loadingProfile={loadingProfile && profile === null}
        defaultProfile={DEFAULT_PROFILE}
        profileStale={profileStale}
        profileApplication={snapshot?.agent.profileApplication}
        profileReadFailed={failure !== null}
        onRetryProfile={failure !== null || profileStale ? () => void load() : undefined}
        memory={memoryView}
        targetKey={targetKey ?? 'none'}
        hideProfileHeader
        onNotice={(message: string) => notify(message, 'ok')}
      />
    </article>
  );
}
