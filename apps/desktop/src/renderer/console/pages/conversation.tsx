/**
 * 对话页：服务里的同一条记录 + 唯一输入框。
 *
 * 只显示服务确认过的消息与本地待确认条目；命令回执不写进快照，所以这里不会
 * 出现「发送成功」的假条目。断线时保留最后确认的内容与时间，把状态标成未知。
 *
 * 这一页是桌宠气泡的全能力镜像：审批/问答卡、工具活动条、附件、`/` 技能浮层都在这里，
 * 但它们都只是同一份快照的投影——任何决定都由服务端的下一次推送推进队列。
 */
import {
  AVATAR_STANDARD_VOCAB,
  errorMessage,
  makeError,
  stripAvatarScriptTags,
  type AgentApprovalPrompt,
  type AgentInteractivePrompt,
  type AgentSkillCatalogEntry,
  type AgentToolActivityView,
  type AvatarPackDescriptor,
  type AvatarVocab,
  type CompanionMaterialRef,
  type CompanionMessage,
} from '@pet/contracts';
import { useEffect, useMemo, useRef, useState, type JSX } from 'react';

import type { VoiceController, VoicePhase } from '@pet/text-client/voice-input-ui';

import { Button, Status } from '../minimal-ui/controls.js';
import { Icon } from '../minimal-ui/icons.js';
import type { AvatarView } from '../../shared/use-avatars.js';
import type { CompanionView } from '../../shared/use-companion.js';
import { newCommandId } from '../../shared/commands.js';
import { agentRiskView, agentToolActivity, agentToolLabel } from '../../shared/agent-labels.js';
import { filterSkills, skillPrefixQuery, skillSendPlan } from '../../shared/skill-filter.js';
import { useAttachments } from '../../shared/use-attachments.js';
import { secondsLeft } from '../../pet/countdown.js';
import { useNow } from '../../pet/use-now.js';

import {
  canSend,
  clockTime,
  connectionView,
  isActive,
  pendingStop,
  sameMessageAttempt,
  type UncertainMessageAttempt,
  sizeLabel,
  taskView,
} from '../../shared/companion-state.js';

type VocabGroup = Readonly<Record<string, readonly string[]>>;

/** 同组词条合并去重；顺序保留先出现的那一份（标准词表在前）。 */
function mergeGroup(groups: readonly VocabGroup[]): Readonly<Record<string, readonly string[]>> {
  const merged = new Map<string, string[]>();
  for (const group of groups) {
    for (const [key, aliases] of Object.entries(group)) {
      const terms = merged.get(key) ?? [];
      for (const alias of aliases) if (!terms.includes(alias)) terms.push(alias);
      merged.set(key, terms);
    }
  }
  return Object.fromEntries(merged);
}

/**
 * 设置台对话记录要剥的标签词表：标准词表 + 所有已安装形象包的词表。
 *
 * 只认标准词表会把第三方包的专有别名（`【计个拍】`、`<鱼鱼乐>`）留在记录里，
 * 看起来像消息本身带了一堆括号；而历史回复可能是在另一只形象下产生的，
 * 所以取的是**整份已安装目录**，不是当前选中的那一只。
 */
export function mergeAvatarVocabs(packs: readonly AvatarPackDescriptor[]): AvatarVocab {
  return {
    actions: mergeGroup([
      AVATAR_STANDARD_VOCAB.actions,
      ...packs.map((pack) => pack.manifest.vocab.actions),
    ]),
    expressions: mergeGroup([
      AVATAR_STANDARD_VOCAB.expressions,
      ...packs.map((pack) => pack.manifest.vocab.expressions),
    ]),
  };
}

export interface ConversationPageProps {
  companion: CompanionView;
  /** 语音 owner 的视图；owner 在外壳上，这里只挂载，不持有设备。 */
  voice: VoiceController;
  onGoToStart: () => void;
  notify: (message: string, tone: 'ok' | 'danger') => void;
  /** 已安装的形象目录：历史回复里的自定义标签要按它剥掉。 */
  avatars?: AvatarView;
}

/** 一条消息一行：用户靠右、Agent 靠左，系统与桌宠互动居中，不与对话气泡混排。 */
function MessageRow({
  message,
  name,
  vocab,
  save,
}: {
  message: CompanionMessage;
  name: string;
  vocab: AvatarVocab;
  save: (materialId: string) => Promise<void>;
}): JSX.Element {
  const mine = message.role === 'user';
  const interaction = message.role === 'notice';
  const who = mine ? '你' : name;
  // 助手回复里的【动作】/<表情> 是给桌宠看的指令，不是给人看的正文。
  // 用户自己的话原样显示：他打出来的标签是他写的字，不该被抹掉。
  const text = mine ? message.text : stripAvatarScriptTags(message.text, vocab);
  const materials = message.materials ?? [];
  const kind = mine ? 'user' : interaction ? 'interaction' : 'pet';
  const materialChips =
    materials.length === 0 ? null : (
      <ul className="chat-materials" data-testid="chat-materials">
        {materials.map((material) => (
          <MaterialChip
            key={material.id}
            material={material}
            // 自己传上去的那份本来就在本机，只显示不提供另存。
            save={mine ? null : save}
          />
        ))}
      </ul>
    );
  return (
    <li
      className={`chat-entry chat-entry--${kind}`}
      data-testid="chat-message"
      data-role={message.role}
    >
      {interaction ? (
        <>
          <p className="chat-interaction">{text}</p>
          {materialChips}
          <span className="chat-time">{clockTime(message.createdAt)}</span>
        </>
      ) : (
        <div className="chat-bubble">
          <p>{text}</p>
          {materialChips}
          <div className="chat-time">
            {who} · {clockTime(message.createdAt)}
          </div>
        </div>
      )}
    </li>
  );
}

/** 用户上传的附件只读；助手的产物可以按材料 id 另存（路径由原生对话框给）。 */
function MaterialChip({
  material,
  save,
}: {
  material: CompanionMaterialRef;
  save: ((materialId: string) => Promise<void>) | null;
}): JSX.Element {
  return (
    <li className="chat-material" data-testid={`chat-material-${material.id}`}>
      <Icon name={material.kind === 'image' ? 'image' : 'paperclip'} />
      <span className="chat-material__name" title={material.name}>
        {material.name}
      </span>
      <span className="chat-material__size">{sizeLabel(material.sizeBytes)}</span>
      {save === null ? null : (
        <button
          type="button"
          className="chat-material__save"
          data-testid={`chat-material-save-${material.id}`}
          onClick={() => void save(material.id)}
        >
          保存
        </button>
      )}
    </li>
  );
}

export function ConversationPage({
  companion,
  voice,
  onGoToStart,
  notify,
  avatars,
}: ConversationPageProps): JSX.Element {
  const state = companion.state;
  const snapshot = state?.snapshot ?? null;
  const name = snapshot?.agent.name ?? '助手';
  // 词表只随已安装目录变化；每条消息都重算一遍是白费的。
  const packs = avatars?.packs ?? [];
  const vocab = useMemo(() => mergeAvatarVocabs(packs), [packs]);
  const [draft, setDraft] = useState('');
  const [skillHint, setSkillHint] = useState<string | null>(null);
  const [skillIndex, setSkillIndex] = useState(0);
  const [pickerDismissed, setPickerDismissed] = useState(false);
  const [dismissedError, setDismissedError] = useState<VoiceController['state'] | null>(null);
  const [deciding, setDeciding] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const inFlight = useRef(false);
  const listRef = useRef<HTMLUListElement>(null);
  const previousCount = useRef(0);
  const follow = useRef(true);
  /** 结果未知的那一次：整份负载不变的重试必须复用同一个 commandId，否则会重复提交。 */
  const uncertain = useRef<UncertainMessageAttempt | null>(null);

  const messages = snapshot?.messages ?? [];
  const sending = state?.pending.some((entry) => entry.status === 'sending') ?? false;
  const sendable = state !== null && canSend(state) && companion.available;
  const live = state?.phase === 'live';
  const model = snapshot?.model;
  const activeModel = model?.connectors.find((entry) => entry.id === model.applied?.connectorId);
  const connectionId = state?.connectionId ?? null;
  const attachments = useAttachments(
    // 桥缺失是真实状态：附件加不进去，也不假装上传成功。
    useMemo(
      () => ({
        uploadMaterial:
          companion.uploadMaterial ??
          (async () => ({ ok: false as const, error: makeError('not-ready') })),
      }),
      [companion.uploadMaterial],
    ),
    {
      connectionId,
      supportsImages: activeModel?.capabilities?.supportsImages === true,
      modelLabel: activeModel?.model ?? '当前模型',
    },
  );
  const skills = snapshot?.skills ?? [];
  const agentPolicy = snapshot?.agentPolicy ?? null;
  const approvals = snapshot?.pendingApprovals ?? [];
  const prompts = snapshot?.pendingPrompts ?? [];
  const activity = activeActivity(snapshot?.toolActivity ?? []);

  const prefix = skillPrefixQuery(draft);
  const candidates = prefix === null ? [] : filterSkills(skills, prefix);
  const pickerOpen = prefix !== null && candidates.length > 0 && !pickerDismissed;

  // 只在新增消息时贴到底部，不抢用户正在读的位置。
  useEffect(() => {
    const node = listRef.current;
    if (node === null) return;
    if (messages.length !== previousCount.current) {
      previousCount.current = messages.length;
      if (follow.current) node.scrollTop = node.scrollHeight;
    }
  }, [messages.length]);

  // 换了一条连接：上一条连接选中的技能不再成立。
  useEffect(() => {
    setSkillHint(null);
    setAgentError(null);
  }, [connectionId]);

  const submit = async (): Promise<void> => {
    const plan = skillSendPlan(draft, skills);
    const text = plan.text.trim();
    if (text === '' || !sendable || inFlight.current || attachments.blocked) return;
    inFlight.current = true;
    const hint = skillHint ?? plan.skillHint ?? undefined;
    const materialIds = attachments.readyIds;
    const payload = {
      text,
      materialIds: [...materialIds],
      skillHint: hint ?? null,
      connectionId,
    };
    // 整份负载都没变的重试复用同一个 commandId；附件/技能/连接一改就是另一件事。
    const previous = uncertain.current;
    const commandId =
      previous !== null && sameMessageAttempt(previous, payload)
        ? previous.commandId
        : newCommandId();
    try {
      const result = await companion.send(
        commandId,
        text,
        undefined,
        materialIds.length === 0 && hint === undefined
          ? undefined
          : {
              ...(materialIds.length === 0 ? {} : { materialIds }),
              ...(hint === undefined ? {} : { skillHint: hint }),
            },
      );
      if (result.outcome === 'accepted') {
        uncertain.current = null;
        setDraft((current) => (current === draft ? '' : current));
        setSkillHint(null);
        attachments.clear();
      } else if (result.outcome === 'uncertain') {
        uncertain.current = { ...payload, commandId };
      } else if (result.outcome === 'failed' && result.error !== null) {
        notify(`发送失败：${result.error}`, 'danger');
      }
    } finally {
      inFlight.current = false;
      input.current?.focus();
    }
  };

  /** 保存产物：只传 ID；路径由原生对话框给，渲染器不碰。 */
  const saveArtifact = async (artifactId: string): Promise<void> => {
    const result = await companion.saveArtifact(artifactId);
    if (!result.ok) {
      notify(`没有保存成功：${errorMessage(result.error)}`, 'danger');
      return;
    }
    notify(
      result.value.status === 'saved'
        ? `已保存 ${result.value.name}（${sizeLabel(result.value.sizeBytes)}）`
        : '已取消，没有写入文件',
      'ok',
    );
  };

  /** 保存回复里的材料：和产物同一条原生另存通道。 */
  const saveMaterial = async (materialId: string): Promise<void> => {
    const result = await companion.saveMaterial(materialId);
    if (!result.ok) {
      notify(`没有保存成功：${errorMessage(result.error)}`, 'danger');
      return;
    }
    notify(
      result.value.status === 'saved'
        ? `已保存 ${result.value.name}（${sizeLabel(result.value.sizeBytes)}）`
        : '已取消，没有写入文件',
      'ok',
    );
  };

  const decide = async (
    approval: AgentApprovalPrompt,
    approved: boolean,
    reason?: string,
  ): Promise<void> => {
    if (deciding) return;
    const call = companion.decideAgentApproval;
    if (call === undefined) return;
    setDeciding(true);
    setAgentError(null);
    try {
      const result = await call({
        approvalId: approval.approvalId,
        approved,
        ...(reason === undefined || reason === '' ? {} : { reason }),
        actionDigest: approval.actionDigest,
        policyEpoch: approval.policyEpoch,
      });
      if (result.ok) return;
      setAgentError(
        result.error.code === 'stale-owner' || result.error.code === 'conflict'
          ? '该审批已失效或已在其他位置处理。'
          : (errorMessage(result.error) ?? '这次决定没有送达。'),
      );
      companion.refresh();
    } finally {
      setDeciding(false);
    }
  };

  const answer = async (input_: {
    answer?: string;
    selectedOption?: string;
    cancelled?: boolean;
  }): Promise<void> => {
    const prompt = prompts[0];
    if (prompt === undefined || deciding) return;
    const call = companion.answerAgentPrompt;
    if (call === undefined) return;
    setDeciding(true);
    setAgentError(null);
    try {
      const result = await call({ promptId: prompt.promptId, ...input_ });
      if (result.ok) return;
      setAgentError(
        result.error.code === 'stale-owner' || result.error.code === 'conflict'
          ? '这条询问已失效或已在其他位置处理。'
          : (errorMessage(result.error) ?? '这次答复没有送达。'),
      );
      companion.refresh();
    } finally {
      setDeciding(false);
    }
  };

  /**
   * 换工作区：必须带上这条 `promptId`。
   *
   * 权限页的「更换文件夹」不带 promptId（它是策略动作），而这里的入口回答的是
   * Agent 的一个具体询问；漏了 promptId，工具请求会一直挂在等待态。
   */
  const pickWorkspaceForPrompt = async (
    promptId: string,
    expectedRevision: number,
  ): Promise<void> => {
    if (deciding) return;
    const call = companion.pickWorkspaceDirectory;
    if (call === undefined) {
      setAgentError('这台机器没有选择工作区的通道。');
      return;
    }
    setDeciding(true);
    setAgentError(null);
    try {
      const result = await call({ expectedRevision, promptId });
      if (!result.ok) {
        setAgentError(errorMessage(result.error) ?? '这次没有换工作区。');
        return;
      }
      // null 是用户在系统对话框里点了取消：不报错，也不推进队列。
      if (result.value === null) return;
      companion.refresh();
    } finally {
      setDeciding(false);
    }
  };

  const stop = async (): Promise<void> => {
    if (stopping) return;
    setStopping(true);
    try {
      await companion.stopForeground();
    } finally {
      setStopping(false);
    }
  };

  const chooseSkill = (skill: AgentSkillCatalogEntry): void => {
    setSkillHint(skill.name);
    setDraft('');
    setPickerDismissed(false);
    input.current?.focus();
  };

  const connection = state === null ? null : connectionView(state);
  const tasks = snapshot?.tasks ?? [];
  const voicePhase = voice.state.phase;
  const voiceRecording = voicePhase === 'recording';
  const voiceBusy =
    voicePhase === 'arming' ||
    voicePhase === 'finishing' ||
    voicePhase === 'transcribing' ||
    voicePhase === 'submitting' ||
    voicePhase === 'retiring';
  // 纯图标按钮没有可见文字：模式与后果只能靠 aria-label/title 在点击前说清。
  const voiceToggleText = voiceRecording
    ? voiceFinishLabel(voice.mode)
    : voiceBusy
      ? voicePhaseLabel(voicePhase)
      : voiceToggleLabel(voice);
  const extrasVisible =
    voicePhase !== 'idle' ||
    attachments.items.length > 0 ||
    attachments.alerts !== null ||
    attachments.warning !== null ||
    skillHint !== null ||
    pickerOpen;

  return (
    <section className="native-conversation-page page--chat" data-testid="conversation-chat">
      <header className="chat-head">
        <div className="chat-head__title">
          <h2>{snapshot === null ? '与服务对话' : `与 ${name} 对话`}</h2>
          <span id="conversation-chat-status" data-tone={connection?.tone ?? 'idle'}>
            {connection === null ? '尚未读取' : connection.label}
          </span>
        </div>
        {state !== null && state.connectionId !== null && state.phase === 'offline' ? (
          <Button
            type="button"
            className="chat-icon-button"
            data-testid="conversation-reconnect"
            aria-label="重新连接"
            title="重新连接"
            onClick={() => void companion.reconnect()}
          >
            <Icon name="refresh" />
          </Button>
        ) : null}
      </header>

      {state === null || snapshot === null ? (
        <article className="card" id="conversation-history">
          <div className="card__body">
            <p className="row__value" role="status">
              {companion.available
                ? '还没有连上服务。先到开始页填地址并输入访问令牌。'
                : '这台机器没有连接服务的通道。'}
            </p>
            <Button data-testid="conversation-go-start" onClick={onGoToStart}>
              打开 Agent 连接
            </Button>
          </div>
        </article>
      ) : (
        <article className="card" id="conversation-history" aria-label="同一条对话记录">
          <ul
            ref={listRef}
            className="chat-stream"
            id="conversation-stream"
            role="log"
            aria-live="polite"
            aria-relevant="additions text"
            aria-label="对话记录"
            tabIndex={0}
            onScroll={() => {
              const node = listRef.current;
              if (node !== null)
                follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 40;
            }}
          >
            {messages.length === 0 && state.pending.length === 0 ? (
              <li className="chat-entry chat-entry--interaction">
                <p className="chat-interaction">
                  还没有对话。直接写下要它做的事，或者给它一个能自己完成的任务。
                </p>
              </li>
            ) : null}
            {messages.map((message) => (
              <MessageRow
                key={message.id}
                message={message}
                name={name}
                vocab={vocab}
                save={saveMaterial}
              />
            ))}
            {/* 待确认条目只有 Main 的元数据，没有正文：不复制用户那句话，也不编时间。 */}
            {state.pending
              .filter((entry) => entry.kind === 'message')
              .map((entry) => (
                <li
                  className="chat-entry chat-entry--interaction"
                  key={entry.commandId}
                  data-testid="chat-pending"
                >
                  <p className="chat-interaction">
                    {entry.status === 'uncertain'
                      ? '上一条消息结果未知：可能已经送达。重试会复用同一次提交。'
                      : '上一条消息正在发送…'}
                  </p>
                </li>
              ))}
          </ul>
          {snapshot.projection?.hasMoreMessages === true ? (
            <p className="row__value">较早的消息未显示，这里只是最近一段记录。</p>
          ) : null}
        </article>
      )}

      {/* 审批与问答：和桌宠气泡同一份队列，各自只投影队首一条。
          key 用 approvalId / promptId：队首换人时局部草稿与拒绝理由必须彻底重置。 */}
      {approvals.length === 0 ? null : (
        <InlineApprovalCard
          key={approvals[0]!.approvalId}
          approval={approvals[0]!}
          count={approvals.length}
          live={live}
          deciding={deciding}
          onDecide={(approved, reason) => void decide(approvals[0]!, approved, reason)}
        />
      )}
      {prompts.length === 0 ? null : (
        <InlinePromptCard
          key={prompts[0]!.promptId}
          prompt={prompts[0]!}
          live={live}
          deciding={deciding}
          remote={state?.mode === 'remote'}
          policyRevision={agentPolicy?.revision ?? null}
          onAnswer={(input_) => void answer(input_)}
          onPickWorkspace={(promptId, expectedRevision) =>
            void pickWorkspaceForPrompt(promptId, expectedRevision)
          }
        />
      )}
      {activity === null ? null : (
        <div className="chat-activity" data-testid="conversation-activity" role="status">
          <span
            className="chat-activity__dot"
            data-running={activity.status === 'running'}
            aria-hidden="true"
          />
          <span className="chat-activity__text" title={activityLine(activity)}>
            {activityLine(activity)}
          </span>
          <Button
            size="small"
            variant="ghost"
            className="chat-icon-button"
            disabled={!live || stopping}
            data-testid="conversation-activity-stop"
            aria-label={stopping ? '停止中' : '停止当前操作'}
            title={stopping ? '停止中…' : '停止'}
            onClick={() => void stop()}
          >
            <Icon name="stop" />
          </Button>
        </div>
      )}
      {agentError === null ? null : (
        <p className="field__error" role="alert">
          {agentError}
        </p>
      )}

      {state !== null && state.error !== null ? (
        <p className="field__error" role="alert">
          {errorMessage(state.error)}
        </p>
      ) : null}
      {companion.notice === null ? null : (
        <p className="row__value" role="status">
          {companion.notice}
        </p>
      )}

      {/* 任务行：状态、定向停止、产物下载各就各位；停止只作用于这一行。 */}
      {state === null || tasks.length === 0 ? null : (
        <section className="card" data-testid="conversation-tasks" aria-label="最近的任务">
          <header className="card__head">
            <h2 className="card__title">最近的任务</h2>
            <Status>{tasks.length}</Status>
          </header>
          <ul className="chat-stream" style={{ maxHeight: 240 }}>
            {tasks.map((task) => {
              const view = taskView(task, state);
              const stopTask = pendingStop(state, task.id);
              return (
                <li className="chat-entry" key={task.id} data-testid="task-row">
                  <div className="chat-bubble">
                    <p>{task.title}</p>
                    <div className="chat-time">
                      <Status tone={view.tone === 'muted' ? 'muted' : view.tone}>
                        {view.label}
                      </Status>
                      {' · '}
                      {clockTime(task.createdAt)}
                    </div>
                    {task.artifacts.length === 0 ? null : (
                      <div className="chat-time">
                        {task.artifacts.map((artifact) => (
                          <Button
                            key={artifact.id}
                            size="small"
                            data-testid="artifact-save"
                            disabled={state.phase !== 'live'}
                            onClick={() => void saveArtifact(artifact.id)}
                          >
                            {artifact.name}
                          </Button>
                        ))}
                      </div>
                    )}
                    {isActive(task.status) && state.phase === 'live' ? (
                      <Button
                        size="small"
                        className="chat-icon-button"
                        data-testid="task-stop"
                        disabled={stopTask !== null}
                        aria-label={stopTask === null ? '停止这个任务' : '已请求停止'}
                        title={stopTask === null ? '停止这个任务' : '已请求停止'}
                        onClick={() => void companion.stopTask(newCommandId(), task.id)}
                      >
                        <Icon name="stop" />
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
          {snapshot?.projection?.hasMoreTasks === true ? (
            <p className="row__value">较早的任务未列出。</p>
          ) : null}
        </section>
      )}

      <form
        className="chat-composer"
        id="conversation-compose"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onDragOver={(event) => {
          event.preventDefault();
          if (attachments.items.length > 0 || event.dataTransfer.types.includes('Files'))
            setDropActive(true);
        }}
        onDragLeave={() => setDropActive(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDropActive(false);
          const picked = [...event.dataTransfer.files];
          if (picked.length > 0) attachments.add(picked);
        }}
        data-drop={dropActive ? 'true' : 'false'}
      >
        {extrasVisible ? (
          <div className="chat-composer__extras">
            <ConversationVoiceBar
              voice={voice}
              dismissedError={dismissedError}
              onDismissError={setDismissedError}
            />
            {attachments.items.length === 0 ? null : (
              <ul className="chat-attachments" data-testid="conversation-attachments">
                {attachments.items.map((item) => (
                  <li className="chat-attachment" key={item.id} data-status={item.status}>
                    {item.previewUrl === null ? (
                      <Icon name="paperclip" />
                    ) : (
                      <img className="chat-attachment__preview" src={item.previewUrl} alt="" />
                    )}
                    <span className="chat-attachment__name" title={item.name}>
                      {item.name}
                    </span>
                    <span className="chat-attachment__size">{sizeLabel(item.sizeBytes)}</span>
                    <button
                      type="button"
                      className="chat-attachment__remove"
                      aria-label={`移除 ${item.name}`}
                      title={`移除 ${item.name}`}
                      data-testid={`conversation-attachment-remove-${item.id}`}
                      onClick={() => attachments.remove(item.id)}
                    >
                      <Icon name="x" size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {attachments.alerts === null ? null : (
              <p className="field__error" role="alert">
                {attachments.alerts}
              </p>
            )}
            {attachments.warning === null ? null : (
              <p className="chat-warning" role="alert">
                {attachments.warning}
              </p>
            )}
            {skillHint === null ? null : (
              <p className="chat-skill-chip" data-testid="conversation-skill-chip">
                <Icon name="sparkles" size={14} />
                <code>{`/${skillHint}`}</code>
                <button
                  type="button"
                  className="chat-skill-chip__remove"
                  aria-label={`取消技能 ${skillHint}`}
                  title={`取消技能 ${skillHint}`}
                  data-testid="conversation-skill-chip-remove"
                  onClick={() => setSkillHint(null)}
                >
                  <Icon name="x" size={14} />
                </button>
              </p>
            )}
            {pickerOpen ? (
              <div
                className="chat-skill-picker"
                role="listbox"
                aria-label="选择技能"
                data-testid="conversation-skill-picker"
              >
                {candidates.map((skill, index) => (
                  <button
                    key={`${skill.sourceTier}-${skill.name}`}
                    type="button"
                    role="option"
                    aria-selected={index === skillIndex}
                    className="chat-skill-picker__item"
                    data-active={index === skillIndex ? 'true' : 'false'}
                    onClick={() => chooseSkill(skill)}
                  >
                    <code>{`/${skill.name}`}</code>
                    <span>{skill.description}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        <Button
          type="button"
          className="chat-attach"
          aria-label="添加附件"
          title="添加附件（最多 4 个）"
          data-testid="conversation-attach"
          disabled={!sendable}
          onClick={() => files.current?.click()}
        >
          <Icon name="plus" />
        </Button>
        <div className="chat-composer__field">
          <textarea
            ref={input}
            className="chat-input"
            id="conversation-input"
            rows={1}
            maxLength={8000}
            spellCheck={false}
            value={draft}
            readOnly={sending}
            aria-label="说点什么"
            placeholder="对它说点什么…（/ 选择技能，可拖入图片或文件）"
            data-testid="conversation-input"
            onChange={(event) => {
              setDraft(event.target.value);
              setSkillIndex(0);
              setPickerDismissed(false);
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onPaste={(event) => {
              const picked = [...event.clipboardData.files];
              if (picked.length === 0) return;
              event.preventDefault();
              attachments.add(picked);
            }}
            onKeyDown={(event) => {
              // 输入法组合态与换行必须先走：中文输入按 Enter 是在确认候选词，
              // Shift+Enter 是换行，两者都不能被 `/` 浮层的「选中技能」抢走。
              if (
                event.nativeEvent.isComposing ||
                composing.current ||
                event.nativeEvent.keyCode === 229
              )
                return;
              if (event.key === 'Enter' && event.shiftKey) return;
              if (pickerOpen) {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  setPickerDismissed(true);
                  return;
                }
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault();
                  const step = event.key === 'ArrowDown' ? 1 : -1;
                  setSkillIndex(
                    (current) => (current + step + candidates.length) % candidates.length,
                  );
                  return;
                }
                if (event.key === 'Enter' || event.key === 'Tab') {
                  const skill = candidates[skillIndex] ?? candidates[0];
                  if (skill !== undefined) {
                    event.preventDefault();
                    chooseSkill(skill);
                    return;
                  }
                }
              }
              if (event.key !== 'Enter') return;
              event.preventDefault();
              void submit();
            }}
          />
        </div>
        <input
          ref={files}
          type="file"
          multiple
          hidden
          data-testid="conversation-attach-input"
          onChange={(event) => {
            const picked = [...(event.target.files ?? [])];
            if (picked.length > 0) attachments.add(picked);
            event.target.value = '';
          }}
        />
        <Button
          type="button"
          className="chat-voice-toggle"
          data-testid="conversation-voice-toggle"
          data-recording={voiceRecording ? 'true' : undefined}
          aria-label={voiceToggleText}
          title={voiceToggleText}
          aria-busy={voiceBusy ? true : undefined}
          disabled={voiceBusy || (voicePhase !== 'recording' && !voice.rules.ok)}
          onClick={() => {
            if (voiceRecording) voice.finish();
            else if (!voiceBusy) {
              setDismissedError(null);
              voice.start();
            }
          }}
        >
          <Icon name={voiceRecording ? 'stop' : 'microphone'} />
        </Button>
        <Button
          type="submit"
          variant="primary"
          className="chat-send"
          aria-label={sending ? '正在发送' : '发送消息'}
          title={sending ? '正在发送…' : '发送（Enter）'}
          aria-busy={sending}
          data-testid="conversation-send"
          disabled={!sendable || sending || !draft.trim() || attachments.blocked}
        >
          <Icon name="corner-down-left" />
        </Button>
      </form>
    </section>
  );
}

/* ---------------------------------------------------------------- 语音条 */

const VOICE_ACTION = 'chat-voice-bar__action';

/** 忙碌阶段的短句：只说真实发生的事，不再补键盘约定或权限小字。 */
function voicePhaseLabel(phase: VoicePhase): string {
  switch (phase) {
    case 'arming':
      return '正在准备麦克风…';
    case 'recording':
      return '正在录音';
    case 'finishing':
      return '正在结束录音…';
    case 'transcribing':
      return '正在转写…';
    case 'submitting':
      return '正在发送…';
    case 'retiring':
      return '正在释放麦克风…';
    default:
      return '';
  }
}

/** 录音中按这次采集的模式精确标注结束动作：录完直接发送还是先预览。 */
function voiceFinishLabel(mode: VoiceController['mode']): string {
  return mode === 'send' ? '结束并发送' : '结束并预览';
}

/**
 * 空闲态的麦克风说明：模式与 20 秒上限必须在点击前就能读到。
 *
 * 直接发送模式下「结束或到 20 秒就自动发送」是用户要承担的后果，
 * 不能只写「语音输入」；不可用时则如实给出 rules.reason。
 */
function voiceToggleLabel(voice: VoiceController): string {
  if (!voice.rules.ok) return voice.rules.reason ?? '语音输入不可用';
  const detail = voice.hint.trim();
  const mode = voice.mode === 'send' ? '录完直接发送' : '录完先预览';
  return detail === '' ? `语音输入（${mode}）` : `语音输入（${mode}，${detail}）`;
}

/**
 * 活动语音条：只在采集真的存在时出现。
 *
 * 所有动作都是自明性图标按钮，名称由 aria-label/title 承担；空闲时整块不渲染，
 * 输入行只有「+ / 输入框 / 麦克风 / 回车」四格。
 */
function ConversationVoiceBar({
  voice,
  dismissedError,
  onDismissError,
}: {
  voice: VoiceController;
  dismissedError: VoiceController['state'] | null;
  onDismissError: (state: VoiceController['state']) => void;
}): JSX.Element | null {
  const { state, level } = voice;
  if (state.phase === 'idle') return null;

  const cancel = (
    <Button
      type="button"
      className={VOICE_ACTION}
      data-testid="voice-cancel"
      aria-label="取消这次语音输入"
      title="取消这次语音输入"
      onClick={voice.cancel}
    >
      <Icon name="x" />
    </Button>
  );

  if (state.phase === 'review') {
    return (
      <div className="chat-voice-bar" data-testid="conversation-voice-bar" data-phase="review">
        <textarea
          className="chat-voice-bar__preview"
          rows={2}
          maxLength={8000}
          value={state.preview ?? ''}
          aria-label="识别结果"
          placeholder="识别结果可以直接改，改完再发送"
          data-testid="voice-preview"
          onChange={(event) => voice.edit(event.target.value)}
        />
        {state.notice === null ? null : (
          <p className="chat-voice-bar__note" role="status">
            {state.notice}
          </p>
        )}
        <div className="chat-voice-bar__row">
          <Button
            type="button"
            variant="primary"
            className={VOICE_ACTION}
            data-testid="voice-send"
            aria-label={state.submitting === null ? '发送识别结果' : '重试发送'}
            title={state.submitting === null ? '发送识别结果' : '重试发送'}
            onClick={voice.send}
          >
            <Icon name="corner-down-left" />
          </Button>
          <Button
            type="button"
            className={VOICE_ACTION}
            data-testid="voice-discard"
            aria-label="放弃识别结果"
            title="放弃识别结果"
            onClick={voice.cancel}
          >
            <Icon name="x" />
          </Button>
        </div>
      </div>
    );
  }

  if (state.phase === 'error') {
    // 释放没有确认是安全阻断：这条提示就是唯一的原因，收掉它只剩一个按不动的麦克风。
    const dismissible = state.release !== 'failed';
    if (dismissible && dismissedError === state) return null;
    return (
      <div className="chat-voice-bar" data-testid="conversation-voice-bar" data-phase="error">
        <div className="chat-voice-bar__row">
          <p className="chat-voice-bar__error" role="alert" data-testid="voice-error">
            {state.notice ??
              (state.error === null ? '语音输入出错了。' : errorMessage(state.error))}
          </p>
          {dismissible ? (
            // 只收起提示，绝不调用 voice.cancel：那会把释放状态重置成已结算。
            <Button
              type="button"
              className={VOICE_ACTION}
              data-testid="voice-cancel"
              aria-label="关闭语音提示"
              title="关闭语音提示"
              onClick={() => onDismissError(state)}
            >
              <Icon name="x" />
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  const recording = state.phase === 'recording';
  const cancellable =
    state.phase === 'arming' ||
    state.phase === 'recording' ||
    state.phase === 'finishing' ||
    state.phase === 'transcribing';
  const finishLabel = voiceFinishLabel(voice.mode);

  return (
    <div className="chat-voice-bar" data-testid="conversation-voice-bar" data-phase={state.phase}>
      <div className="chat-voice-bar__row">
        <span className="chat-voice-bar__state" data-testid="voice-state" role="status">
          {recording
            ? voicePhaseLabel('recording')
            : (state.notice ?? voicePhaseLabel(state.phase))}
        </span>
        {recording ? (
          <Button
            type="button"
            variant="primary"
            className={VOICE_ACTION}
            data-testid="voice-finish"
            aria-label={finishLabel}
            title={finishLabel}
            onClick={voice.finish}
          >
            <Icon name="stop" />
          </Button>
        ) : null}
        {cancellable ? cancel : null}
        {state.phase === 'transcribing' && state.notice !== null ? (
          <Button
            type="button"
            className={VOICE_ACTION}
            data-testid="voice-recover"
            aria-label="重新读取转写结果"
            title="重新读取转写结果"
            onClick={voice.recover}
          >
            <Icon name="refresh" />
          </Button>
        ) : null}
      </div>
      {recording ? (
        <div
          className="chat-voice-bar__level"
          role="progressbar"
          aria-label="输入音量"
          aria-valuenow={Math.round(Math.min(1, level) * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          data-testid="voice-level"
        >
          <i style={{ width: `${Math.round(Math.min(1, level) * 100)}%` }} />
        </div>
      ) : null}
    </div>
  );
}

/* ---------------------------------------------------------------- 内联卡片 */

/**
 * 内联审批卡：与桌宠气泡同一份契约。
 *
 * 调用方用 `key={approval.approvalId}` 挂载，所以队首换人时这里的拒绝理由、
 * 展开态与倒计时都会自动重来，不需要手工清理。
 */
function InlineApprovalCard({
  approval,
  count,
  live,
  deciding,
  onDecide,
}: {
  approval: AgentApprovalPrompt;
  count: number;
  live: boolean;
  deciding: boolean;
  onDecide: (approved: boolean, reason?: string) => void;
}): JSX.Element {
  const [reason, setReason] = useState('');
  const [open, setOpen] = useState(false);
  const now = useNow(live);
  const risk = agentRiskView(approval.riskTier);
  const left = secondsLeft(approval.expiresAt, now);
  const expired = left <= 0;
  const disabled = !live || deciding || expired;
  return (
    <section className="chat-agent-card" data-testid="conversation-approval-card">
      <header className="chat-agent-card__head">
        <span className="chat-agent-card__label">
          {`待审批 · ${agentToolLabel(approval.toolName)}`}
          {' · '}
          <Status tone={risk.tone}>{risk.label}</Status>
        </span>
        {count > 1 ? <span className="chat-agent-card__count">{`1 / ${count}`}</span> : null}
      </header>
      <p className="chat-agent-card__summary">{approval.summary}</p>
      <code className="chat-agent-card__target" title={approval.target}>
        {approval.target}
      </code>
      <p className="row__desc" role="status" data-testid="conversation-approval-countdown">
        {expired ? '已超时，等待服务确认结果' : `剩余 ${left}s`}
      </p>
      {open ? (
        <div className="chat-agent-card__form">
          <input
            className="input"
            type="text"
            maxLength={300}
            value={reason}
            placeholder="写下原因或替代要求…"
            aria-label="拒绝原因"
            disabled={disabled}
            data-testid="conversation-approval-reason"
            onChange={(event) => setReason(event.target.value)}
          />
          <Button
            size="small"
            disabled={disabled}
            data-testid="conversation-approval-deny-reason"
            onClick={() => onDecide(false, reason.trim())}
          >
            提交拒绝
          </Button>
        </div>
      ) : null}
      <div className="chat-agent-card__actions">
        <Button
          variant="primary"
          size="small"
          disabled={disabled}
          data-testid="conversation-approval-allow"
          onClick={() => onDecide(true)}
        >
          仅本次允许
        </Button>
        <Button
          size="small"
          disabled={disabled}
          data-testid="conversation-approval-deny"
          onClick={() => onDecide(false)}
        >
          拒绝
        </Button>
        <Button
          size="small"
          variant="ghost"
          disabled={disabled}
          aria-expanded={open}
          data-testid="conversation-approval-reason-toggle"
          onClick={() => setOpen((value) => !value)}
        >
          拒绝并说明
        </Button>
      </div>
      {!live ? (
        <p className="row__desc" role="status" data-testid="conversation-approval-offline">
          连接已断开，重连后确认处置结果；在此之前不会替服务断言已拒绝。
        </p>
      ) : null}
    </section>
  );
}

/**
 * 内联问答卡：`workspace-pick` 直接走原生目录选择（带 promptId），
 * `ask-user` 严格遵守 `allowFreeText === false`，倒计时归零即禁用。
 *
 * 调用方用 `key={prompt.promptId}` 挂载，换一条询问时草稿自动清空。
 */
function InlinePromptCard({
  prompt,
  live,
  deciding,
  remote,
  policyRevision,
  onAnswer,
  onPickWorkspace,
}: {
  prompt: AgentInteractivePrompt;
  live: boolean;
  deciding: boolean;
  remote: boolean;
  policyRevision: number | null;
  onAnswer: (input: { answer?: string; selectedOption?: string; cancelled?: boolean }) => void;
  onPickWorkspace: (promptId: string, expectedRevision: number) => void;
}): JSX.Element {
  const [answer, setAnswer] = useState('');
  const now = useNow(live);
  const left = secondsLeft(prompt.expiresAt, now);
  const expired = left <= 0;
  const disabled = !live || deciding || expired;
  const [expanded, setExpanded] = useState(false);
  const options = prompt.kind === 'ask-user' ? (prompt.options ?? []) : [];
  const visibleOptions = expanded ? options : options.slice(0, 4);
  // allowFreeText === false 就是不许自由输入：没有选项时也不给一个能打字的口子。
  const showInput =
    prompt.kind === 'ask-user' && (prompt.allowFreeText !== false || options.length === 0);
  const canPickWorkspace = !remote && policyRevision !== null;
  return (
    <section className="chat-agent-card" data-testid="conversation-prompt-card">
      <header className="chat-agent-card__head">
        <span className="chat-agent-card__label">
          {prompt.kind === 'workspace-pick' ? '更换工作区' : '需要你的答复'}
        </span>
      </header>
      <p className="chat-agent-card__summary">{prompt.question}</p>
      <p className="row__desc" role="status" data-testid="conversation-prompt-countdown">
        {expired ? '已超时，等待服务确认结果' : `剩余 ${left}s`}
      </p>
      {options.length === 0 ? null : (
        <div className="chat-agent-card__actions">
          {visibleOptions.map((option, index) => (
            <Button
              key={option}
              size="small"
              disabled={disabled}
              data-testid={`conversation-prompt-option-${index}`}
              onClick={() => onAnswer({ selectedOption: option })}
            >
              {option}
            </Button>
          ))}
          {options.length > 4 ? (
            <Button
              size="small"
              variant="ghost"
              disabled={disabled}
              aria-expanded={expanded}
              data-testid="console-prompt-options-expand"
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? '收起选项' : `展开其余 ${options.length - 4} 个选项`}
            </Button>
          ) : null}
        </div>
      )}
      {prompt.kind === 'workspace-pick' ? (
        <>
          {remote ? (
            <p className="row__desc" role="status" data-testid="conversation-prompt-remote">
              远端模式不支持绑定本机目录，工作区由服务端管理。
            </p>
          ) : null}
          <div className="chat-agent-card__actions">
            <Button
              size="small"
              variant="primary"
              disabled={disabled || !canPickWorkspace}
              title={
                remote
                  ? '远端模式不支持绑定本机目录'
                  : canPickWorkspace
                    ? '打开系统目录选择器'
                    : '还没有读到权限策略，稍后再试'
              }
              data-testid="conversation-prompt-workspace-pick"
              onClick={() => {
                if (policyRevision === null) return;
                onPickWorkspace(prompt.promptId, policyRevision);
              }}
            >
              选择文件夹
            </Button>
          </div>
        </>
      ) : null}
      {showInput ? (
        <div className="chat-agent-card__form">
          <input
            className="input"
            type="text"
            maxLength={500}
            value={answer}
            placeholder="输入简短答复…"
            aria-label="答复"
            disabled={disabled}
            data-testid="conversation-prompt-input"
            onChange={(event) => setAnswer(event.target.value)}
          />
          <Button
            size="small"
            disabled={disabled || answer.trim() === ''}
            data-testid="conversation-prompt-submit"
            onClick={() => onAnswer({ answer: answer.trim() })}
          >
            提交
          </Button>
        </div>
      ) : null}
      <div className="chat-agent-card__actions">
        <Button
          size="small"
          variant="ghost"
          disabled={disabled}
          data-testid="conversation-prompt-cancel"
          onClick={() => onAnswer({ cancelled: true })}
        >
          跳过 / 取消
        </Button>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- 纯推导 */

/** 队尾还在进行的那一条工具调用：后来的覆盖前面的，符合「现在在做什么」。 */
export function activeActivity(
  activity: readonly AgentToolActivityView[],
): AgentToolActivityView | null {
  for (let index = activity.length - 1; index >= 0; index -= 1) {
    const entry = activity[index];
    if (
      entry !== undefined &&
      (entry.status === 'running' ||
        entry.status === 'waiting-approval' ||
        entry.status === 'waiting-user')
    )
      return entry;
  }
  return null;
}

/** 一行活动描述：服务给了 label 就用它，缺了再回退工具中文名。 */
export function activityLine(entry: AgentToolActivityView): string {
  const tool = agentToolActivity(entry.toolName);
  if (entry.status === 'waiting-approval') return `等待你确认：${entry.label || tool}`;
  if (entry.status === 'waiting-user') return `等待你的答复：${entry.label || tool}`;
  return entry.label !== '' ? entry.label : `正在${tool}…`;
}
