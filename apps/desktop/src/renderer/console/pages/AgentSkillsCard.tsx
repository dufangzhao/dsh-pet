/**
 * Agent 技能（Skills）：三级目录的只读投影 + 启用开关。
 *
 * 目录只有一份来源：服务端的 `/api/skills`（经 companion.readSkills / rescanSkills）。
 * 快照里已经带了同一份投影，所以这里默认直接显示它；`[刷新]` 走**实盘重扫**，
 * 读到的新目录连 `revision` 一起留下——切换时原样带回去做 CAS。
 *
 * 层级顺序固定为工作区 > 用户 > 内置，同名时高层覆盖低层。覆盖提示说清是谁盖住了谁，
 * 但不隐藏被覆盖的那一条：用户需要知道它存在、只是没生效。
 */
import type {
  AgentSkillCatalogEntry,
  AgentSkillCatalogView,
  SkillSourceTier,
} from '@pet/contracts';
import { useCallback, useLayoutEffect, useRef, useState, type JSX } from 'react';

import { errorText } from '../../shared/companion-state.js';
import { SKILL_TIER_RANK, skillTierLabel } from '../../shared/skill-filter.js';
import type { CompanionView } from '../../shared/use-companion.js';
import { Button, Card, Status } from '../minimal-ui/controls.js';
import { Icon } from '../minimal-ui/icons.js';

const TIERS: readonly {
  readonly tier: SkillSourceTier;
  readonly title: string;
  readonly note: string;
}[] = [
  {
    tier: 'workspace',
    title: '工作区技能',
    note: '<workspace>/.agents/skills · 同名优先覆盖下级',
  },
  { tier: 'user', title: '用户技能', note: '<userData>/skills' },
  { tier: 'builtin', title: '内置技能', note: '<appResources>/skills' },
];

/** 同名跨层时谁生效：`covers` 压住了下级，`covered` 被上级盖住。 */
export function skillOverlap(
  skills: readonly AgentSkillCatalogEntry[],
  entry: AgentSkillCatalogEntry,
): 'covers' | 'covered' | null {
  if (!entry.valid) return null;
  const others = skills.filter((skill) => skill.valid && skill.name === entry.name);
  const mine = SKILL_TIER_RANK[entry.sourceTier];
  if (others.some((skill) => SKILL_TIER_RANK[skill.sourceTier] < mine)) return 'covered';
  return others.some((skill) => SKILL_TIER_RANK[skill.sourceTier] > mine) ? 'covers' : null;
}

/** 固定按三级分组，组内按名字排序；空组仍然保留标题与说明。 */
export function groupSkills(skills: readonly AgentSkillCatalogEntry[]): readonly {
  readonly tier: SkillSourceTier;
  readonly title: string;
  readonly note: string;
  readonly entries: readonly AgentSkillCatalogEntry[];
}[] {
  return TIERS.map((tier) => ({
    ...tier,
    entries: skills
      .filter((skill) => skill.sourceTier === tier.tier)
      .slice()
      .sort((left, right) => left.name.localeCompare(right.name)),
  }));
}

export interface AgentSkillsCardProps {
  companion: CompanionView;
  notify: (message: string, tone: 'ok' | 'danger') => void;
}

export function AgentSkillsCard({ companion, notify }: AgentSkillsCardProps): JSX.Element {
  const snapshotSkills = companion.state?.snapshot?.skills;
  const connectionId = companion.state?.connectionId ?? null;
  const remote = companion.state?.mode === 'remote';
  const live = companion.state?.phase === 'live';
  /** 主动读到的目录与它属于哪条连接：换连接后旧目录立刻作废。 */
  const [catalog, setCatalog] = useState<{
    readonly connectionId: string | null;
    readonly view: AgentSkillCatalogView;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(false);
  const connectionIdRef = useRef(connectionId);
  const actionTicket = useRef(0);
  const directoryTicket = useRef(0);

  useLayoutEffect(() => {
    connectionIdRef.current = connectionId;
    alive.current = true;
    return () => {
      alive.current = false;
      actionTicket.current += 1;
      directoryTicket.current += 1;
    };
  }, [connectionId]);

  const beginAction = useCallback(
    (sequence: { current: number }) => {
      const capturedConn = connectionId;
      const ticket = (sequence.current += 1);
      return () =>
        alive.current && connectionIdRef.current === capturedConn && sequence.current === ticket;
    },
    [connectionId],
  );

  const ownedView = catalog?.connectionId === connectionId ? catalog.view : null;

  /** 保留同一动作的代次：切换技能需要先读目录时，两次请求都属于这一次切换。 */
  const readCatalog = useCallback(
    async (rescan: boolean, current: () => boolean): Promise<AgentSkillCatalogView | null> => {
      const call = rescan ? (companion.rescanSkills ?? companion.readSkills) : companion.readSkills;
      if (call === undefined) {
        setError('这台机器没有读取技能目录的通道。');
        return null;
      }
      const result = await call();
      if (!current()) return null;
      if (!result.ok) {
        setError(errorText(result.error) ?? '读取技能目录失败。');
        return null;
      }
      setCatalog({ connectionId, view: result.value });
      return result.value;
    },
    [companion, connectionId],
  );

  const read = useCallback(async (): Promise<void> => {
    const current = beginAction(actionTicket);
    setError(null);
    setLoading(true);
    try {
      await readCatalog(true, current);
    } finally {
      if (current()) setLoading(false);
    }
  }, [beginAction, readCatalog]);

  const toggle = useCallback(
    async (entry: AgentSkillCatalogEntry): Promise<void> => {
      const call = companion.toggleSkill;
      if (call === undefined) {
        setError('这台机器没有切换技能的通道。');
        return;
      }
      const current = beginAction(actionTicket);
      setBusy(entry.name);
      setError(null);
      try {
        const base = ownedView ?? (await readCatalog(false, current));
        if (base === null || !current()) return;
        const result = await call({
          name: entry.name,
          enabled: !entry.enabled,
          expectedRevision: base.revision,
        });
        if (!current()) return;
        if (!result.ok) {
          setError(errorText(result.error) ?? '这次切换没有送达。');
          return;
        }
        setCatalog({ connectionId, view: result.value });
        notify(`已${entry.enabled ? '停用' : '启用'}技能 ${entry.name}。`, 'ok');
      } finally {
        if (current()) setBusy(null);
      }
    },
    [beginAction, companion, connectionId, notify, ownedView, readCatalog],
  );

  const openDirectory = useCallback(async (): Promise<void> => {
    const call = companion.openUserSkillsDirectory;
    if (call === undefined) {
      setError('这台机器没有打开技能目录的通道。');
      return;
    }
    const current = beginAction(directoryTicket);
    const result = await call();
    if (!current()) return;
    if (!result.ok) setError(errorText(result.error) ?? '没能打开用户技能目录。');
  }, [beginAction, companion]);

  const skills = ownedView?.skills ?? snapshotSkills ?? [];

  return (
    <Card
      title="Agent 技能（Skills）"
      testId="skills-card"
      action={
        <>
          <Button
            size="small"
            variant="ghost"
            disabled={loading || busy !== null}
            data-testid="skills-refresh"
            onClick={() => void read()}
          >
            {loading ? '重扫中…' : '刷新'}
          </Button>
          <Button
            size="small"
            variant="ghost"
            icon={<Icon name="folder" />}
            disabled={!live || remote}
            title={
              remote ? '远端模式的技能目录在服务端机器上，本机打不开' : '打开 <userData>/skills'
            }
            data-testid="skills-open-user-dir"
            onClick={() => void openDirectory()}
          >
            打开用户技能目录
          </Button>
        </>
      }
    >
      {error === null ? null : (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
      {skills.length === 0 ? (
        <p className="row__desc">还没有可用的技能。</p>
      ) : (
        groupSkills(skills).map((group) => (
          <section
            className="plugin-module"
            key={group.tier}
            data-testid={`skills-tier-${group.tier}`}
          >
            <h2 className="plugin-module__title">{group.title}</h2>
            <p className="plugin-module__note">{group.note}</p>
            {group.entries.length === 0 ? (
              <p className="row__desc">
                {group.tier === 'user'
                  ? '将含 SKILL.md 的目录放入用户技能文件夹后点击刷新即可加载。'
                  : '这个层级还没有技能。'}
              </p>
            ) : (
              <div className="plugin-rows">
                {group.entries.map((skill) => {
                  const overlap = skillOverlap(skills, skill);
                  const blocked = !skill.valid || !live || loading || busy !== null;
                  return (
                    <article
                      className="plugin-row"
                      key={`${skill.sourceTier}-${skill.name}`}
                      data-testid={`skill-row-${skill.sourceTier}-${skill.name}`}
                      data-valid={skill.valid ? 'true' : 'false'}
                    >
                      <div className="plugin-row__line">
                        <h3 className="plugin-row__name">
                          <code>{skill.name}</code>
                        </h3>
                        <span className="plugin-row__tag">{skillTierLabel(skill.sourceTier)}</span>
                        {overlap === null ? null : (
                          <span className="plugin-row__tag">
                            {overlap === 'covers' ? '覆盖下级' : '已被上级覆盖'}
                          </span>
                        )}
                        <span className="plugin-row__state">
                          <Status tone={!skill.valid ? 'danger' : skill.enabled ? 'ok' : 'muted'}>
                            {!skill.valid ? '校验失败' : skill.enabled ? '已启用' : '已停用'}
                          </Status>
                        </span>
                        <label className="plugin-toggle" title="启用">
                          <span className="switch">
                            <input
                              type="checkbox"
                              role="switch"
                              aria-label={`启用技能 ${skill.name}`}
                              data-testid={`skill-toggle-${skill.sourceTier}-${skill.name}`}
                              checked={skill.valid && skill.enabled}
                              disabled={blocked}
                              onChange={() => void toggle(skill)}
                            />
                            <i aria-hidden="true" />
                          </span>
                        </label>
                      </div>
                      {skill.description === '' ? null : (
                        <p className="plugin-row__note">{skill.description}</p>
                      )}
                      {skill.valid ? null : (
                        <p className="plugin-row__note" role="alert">
                          {skill.error ?? '这个技能没有通过校验，暂时不能启用。'}
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        ))
      )}
    </Card>
  );
}
