/**
 * 习惯页：界面配色、气泡示例、右键/悬停快捷按键与日常配套设置。
 *
 * 这一页不碰形象、大小与帧率——那些是桌宠本体的设置，住在「桌宠」页。
 * 每一项都直接保存一次（带 expectedRevision 的 CAS）；失败时说明原因并保留宿主那一份，
 * 界面不保存"将要生效的值"。
 *
 * 版本与更新只陈述事实：自动更新还没接服务器，就不放一个按不动的开关。
 */
import type { DesktopPresentationPreferences } from '@pet/contracts';
import { useState, type CSSProperties, type JSX } from 'react';

import { Card } from '../minimal-ui/controls.js';
import { MinimalThemeStudio } from '../minimal-ui/theme-studio.js';
import { useRevealedText } from '../../pet/use-bubble-motion.js';
import type { LocalPresentationView } from '../../shared/use-local-presentation.js';
import { RangeRow, ToggleRow } from './pet.js';

export interface AppearancePageProps {
  presentation: LocalPresentationView;
  notify: (message: string, tone: 'ok' | 'danger') => void;
  /** 应用版本；读不到时如实说"本地构建"，不编一个版本号。 */
  appVersion?: string | null;
}

type Preferences = Readonly<DesktopPresentationPreferences>;

/** 悬停/右键菜单里那 6 个真接线的动作。顺序就是保存进记录的顺序。 */
export const HOVER_ACTIONS = [
  { id: 'chat', text: '文字聊天', note: '打开聊天输入框' },
  { id: 'theme', text: '深浅主题', note: '快速切换浅色/深色' },
  { id: 'sound', text: '音效开关', note: '开关音效与语音朗读' },
  { id: 'roam', text: '自主走动', note: '切换安静走动/原地待着' },
  { id: 'dress', text: '更换形象', note: '直接打开「桌宠」设置页' },
  { id: 'hide', text: '隐藏桌宠', note: '暂时隐藏桌宠，可从托盘恢复' },
] as const;

type HoverAction = (typeof HOVER_ACTIONS)[number]['id'];

/**
 * 记录里可能留着已经下线的键（旧资料里的 `voice`）：保存时按固定顺序过滤，
 * 只留这 6 个真的接线的动作，菜单里不会出现按了没反应的一格。
 */
export function hoverSelection(stored: readonly string[]): readonly HoverAction[] {
  return HOVER_ACTIONS.filter((action) => stored.includes(action.id)).map((action) => action.id);
}

/** 气泡示例的固定文案：字号与速度都拿它来演示。 */
const BUBBLE_SAMPLE = '你好呀！这是当前字号和出现速度的气泡示例，调整下方滑杆会立刻变化。';

export function AppearancePage({
  presentation,
  notify,
  appVersion = null,
}: AppearancePageProps): JSX.Element {
  const preferences = presentation.snapshot?.preferences ?? null;
  const disabled = presentation.saving || !presentation.available;

  const save = async (
    patch: Parameters<LocalPresentationView['save']>[0],
    label: string,
    expectedRevision?: number,
  ) => {
    const ok = await presentation.save(patch, expectedRevision);
    if (!ok) notify(`这个选择没有写进去：${label}`, 'danger');
    return ok;
  };

  if (preferences === null) {
    return (
      <Card title="习惯">
        <p className="row__value" role="status">
          {presentation.loading ? '正在读取外观记录…' : '这台机器没有可用的外观记录。'}
        </p>
        {presentation.error === null ? null : (
          <p className="field__error" role="alert">
            {presentation.error}
          </p>
        )}
      </Card>
    );
  }

  return (
    <>
      {/* 界面配色仍由原来那一个主题所有者管：它自带白卡，这里不再套第二层。 */}
      <MinimalThemeStudio />

      <BubbleCard
        preferences={preferences}
        revision={presentation.snapshot?.revision}
        disabled={disabled}
        save={save}
      />
      <HoverCard preferences={preferences} disabled={disabled} save={save} />
      <HabitsCard
        preferences={preferences}
        disabled={disabled}
        save={save}
        appVersion={appVersion}
      />

      {presentation.notice === null ? null : (
        <p className="field__error" role="alert">
          {presentation.notice}
        </p>
      )}
      {presentation.error === null ? null : (
        <p className="field__error" role="alert">
          {presentation.error}
        </p>
      )}
    </>
  );
}

type Save = (
  patch: Partial<DesktopPresentationPreferences>,
  label: string,
  expectedRevision?: number,
) => Promise<boolean>;

/** 卡二：气泡字号与出现速度，用一段真会动的示例说清它们的效果。 */
function BubbleCard({
  preferences,
  revision,
  disabled,
  save,
}: {
  preferences: Preferences;
  revision: number | undefined;
  disabled: boolean;
  save: Save;
}): JSX.Element {
  // 草稿只活在这一屏，由 RangeRow 统一驱动：拖动中不受外部刷新打断，松手/回退/同步全部一致。
  const [fontSizeDraft, setFontSizeDraft] = useState(preferences.bubbleFontSize);
  const [speedDraft, setSpeedDraft] = useState(preferences.bubbleSpeed);

  return (
    <Card title="气泡大小与速度示例">
      <BubblePreview
        fontSize={fontSizeDraft}
        speed={speedDraft}
        reducedMotion={preferences.reducedMotion}
      />

      <RangeRow
        label="气泡字号"
        note="按桌宠气泡的基准字号等比缩放。"
        min={80}
        max={160}
        unit="%"
        value={preferences.bubbleFontSize}
        revision={revision}
        disabled={disabled}
        testId="pref-bubbleFontSize"
        onDraft={setFontSizeDraft}
        onCommit={(next, expectedRevision) =>
          save({ bubbleFontSize: next }, '气泡字号', expectedRevision)
        }
      />
      <RangeRow
        label="气泡出现速度"
        note="100% 是默认速度，越大出现得越快。"
        min={50}
        max={200}
        unit="%"
        value={preferences.bubbleSpeed}
        revision={revision}
        disabled={disabled}
        testId="pref-bubbleSpeed"
        onDraft={setSpeedDraft}
        onCommit={(next, expectedRevision) =>
          save({ bubbleSpeed: next }, '气泡出现速度', expectedRevision)
        }
      />

      <div className="rows">
        <ToggleRow
          label="显示回复气泡"
          checked={preferences.saidBubble}
          disabled={disabled}
          testId="pref-saidBubble"
          onChange={(next) => void save({ saidBubble: next }, '显示回复气泡')}
        />
        <ToggleRow
          label="显示处理状态气泡"
          checked={preferences.statusBubble}
          disabled={disabled}
          testId="pref-statusBubble"
          onChange={(next) => void save({ statusBubble: next }, '显示处理状态气泡')}
        />
        <ToggleRow
          label="双击桌宠打开聊天"
          checked={preferences.doubleClickTyping}
          disabled={disabled}
          testId="pref-doubleClickTyping"
          onChange={(next) => void save({ doubleClickTyping: next }, '双击桌宠打开聊天')}
        />
      </div>
    </Card>
  );
}

/**
 * 气泡示例：字号与桌面那只同一条公式（13px × 百分比），
 * 逐字节奏复用桌宠同款 useRevealedText（内部就是 BubbleTextReveal）——
 * 100% 是每字 50ms，标点另有停顿。
 *
 * 速度是**实时**参数：播放中途拖动滑杆，下一字立刻按新速度走，不用等这一遍演完。
 * 减少动画时直接给全文；卸载时钩子自己 stop()，不留计时器。
 */
function BubblePreview({
  fontSize,
  speed,
  reducedMotion,
}: {
  fontSize: number;
  speed: number;
  reducedMotion: boolean;
}): JSX.Element {
  /** 0 = 还没点过重播：示例安静地显示全文，不自己开演。 */
  const [runId, setRunId] = useState(0);
  return (
    <div className="bubble-preview" data-testid="bubble-preview">
      <div className="bubble-preview__head">
        <span className="field__label">示例</span>
        <button
          type="button"
          className="btn btn--small btn--quiet"
          data-testid="bubble-preview-replay"
          onClick={() => setRunId((count) => count + 1)}
        >
          重播示例
        </button>
      </div>
      <p
        className="bubble-preview__bubble"
        style={{ fontSize: (13 * fontSize) / 100 } as CSSProperties}
      >
        {runId === 0 ? (
          BUBBLE_SAMPLE
        ) : (
          // key 换一遍就重挂：同一个速度连点两次也要从头再演。
          <BubblePreviewRun key={runId} speed={speed} reducedMotion={reducedMotion} />
        )}
      </p>
    </div>
  );
}

/** 一遍真的逐字演示。挂载即开演，卸载即停表。 */
function BubblePreviewRun({
  speed,
  reducedMotion,
}: {
  speed: number;
  reducedMotion: boolean;
}): JSX.Element {
  return <>{useRevealedText(BUBBLE_SAMPLE, !reducedMotion, speed)}</>;
}

/** 卡三：右键菜单与悬停快捷按键。6 个真接线的动作，勾几个就出现几个。 */
function HoverCard({
  preferences,
  disabled,
  save,
}: {
  preferences: Preferences;
  disabled: boolean;
  save: Save;
}): JSX.Element {
  const selected = hoverSelection(preferences.hover);

  const toggle = (id: HoverAction, next: boolean): void => {
    const wanted = new Set<HoverAction>(selected);
    if (next) wanted.add(id);
    else wanted.delete(id);
    // 保存时按固定顺序过滤：旧资料里的 `voice` 这类下线键不会再被写回去。
    void save(
      { hover: HOVER_ACTIONS.filter((action) => wanted.has(action.id)).map((a) => a.id) },
      '快捷按键',
    );
  };

  return (
    <Card title="右键与悬停快捷按键">
      <p className="field__hint">
        控制右键桌宠弹出的功能按键，以及悬停在桌宠旁显示的快捷入口。菜单顶部的「设置」与「退出」始终保留。
      </p>
      <div className="action-picker" data-testid="pref-hover-actions">
        {HOVER_ACTIONS.map((action) => (
          <label className="action-chip" key={action.id}>
            <input
              type="checkbox"
              checked={selected.includes(action.id)}
              disabled={disabled}
              data-testid={`pref-hover-${action.id}`}
              onChange={(event) => toggle(action.id, event.target.checked)}
            />
            <span className="action-chip__body">
              <span className="action-chip__name">{action.text}</span>
              <span className="action-chip__note">{action.note}</span>
            </span>
          </label>
        ))}
      </div>
    </Card>
  );
}

/** 卡四：音效、位置记忆与版本。 */
function HabitsCard({
  preferences,
  disabled,
  save,
  appVersion,
}: {
  preferences: Preferences;
  disabled: boolean;
  save: Save;
  appVersion: string | null;
}): JSX.Element {
  return (
    <Card title="常规习惯与更新">
      <div className="rows">
        <ToggleRow
          label="开启音效与朗读"
          note="关闭后，桌宠的动作音效与语音朗读一起安静。"
          checked={preferences.soundEnabled}
          disabled={disabled}
          testId="pref-soundEnabled"
          onChange={(next) => void save({ soundEnabled: next }, '开启音效与朗读')}
        />
        <ToggleRow
          label="记住桌宠横向位置"
          note="下次启动时恢复上次停靠在任务栏上的横向位置。"
          checked={preferences.rememberPosition}
          disabled={disabled}
          testId="pref-rememberPosition"
          onChange={(next) => void save({ rememberPosition: next }, '记住桌宠横向位置')}
        />
      </div>

      <div className="rows" data-testid="habits-update-info">
        <div className="row">
          <span className="row__text">
            <span className="row__label">版本与更新</span>
            <span className="row__desc">
              自动更新暂未接入更新服务器；当前版本支持从发布包手动更新。
            </span>
          </span>
          <span className="row__value">{appVersion ?? '本地构建'}</span>
        </div>
      </div>
    </Card>
  );
}
