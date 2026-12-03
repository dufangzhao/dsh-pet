/**
 * 模型网关页：DSH 风格的三段卡片——当前生效概览、Magpie 网关、手动自定义供应商。
 *
 * 三段都只描述服务里的真实事实：生效模型、真实网络校验状态、图像模型目录。
 * 「未测试」就说未测试；图像模型没配就说没配，不拿文本模型冒充。
 */
import type {
  CompanionImageCatalog,
  CompanionImageModelEntry,
  CompanionModelView,
} from '@pet/contracts';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';

import { companionTargetKey, errorText } from '../../shared/companion-state.js';
import { sameModelBinding } from '../../shared/magpie-model.js';
import type { CompanionView } from '../../shared/use-companion.js';
import { Button, Card, Status, type StatusTone } from '../minimal-ui/controls.js';
import { Icon } from '../minimal-ui/icons.js';
import { ManualProvidersCard } from './ManualProvidersCard.js';
import { TextModelSection } from './start.js';

/** 生效模型的一行事实：谁在跑、能力多大、测试过没有。 */
interface ActiveSummary {
  readonly connectorLabel: string;
  readonly modelLabel: string;
  readonly contextWindow: number | null;
  readonly maxOutputTokens: number | null;
  readonly supportsImages: boolean | null;
  readonly checkLabel: string;
  readonly checkTone: StatusTone;
  readonly checkDetail: string | null;
}

/** 顶栏的测试结论只属于当前生效的绑定。 */
export function checkVerdict(model: CompanionModelView): {
  readonly label: string;
  readonly tone: StatusTone;
  readonly detail: string | null;
} {
  const check = model.check;
  if (
    check.state !== 'unconfigured' &&
    check.state !== 'configured' &&
    !sameModelBinding(check.binding, model.applied)
  )
    return {
      label: '测试结论已过期',
      tone: 'warn',
      detail: '最近一次测试的绑定与当前生效模型不一致，请重新测试。',
    };
  switch (check.state) {
    case 'unconfigured':
      return { label: '未配置', tone: 'muted', detail: null };
    case 'configured':
      return { label: '已配置，未测试', tone: 'warn', detail: null };
    case 'validating':
      return { label: '正在测试…', tone: 'warn', detail: null };
    case 'failed':
      return {
        label: '测试失败',
        tone: 'danger',
        detail: errorText(check.error) ?? '连接测试失败。',
      };
    case 'verified':
      // 模拟校验没有真的连上模型：绝不能借用「已通过」的绿色。
      if (check.evidence !== 'network')
        return {
          label: '模拟校验（非真实网络）',
          tone: 'muted',
          detail: '这次只有模拟验证，没有真的连上模型。',
        };
      return { label: '真实网络已通过', tone: 'ok', detail: null };
  }
}

/** 从服务视图读出概览；没有绑定就只说事实，不编一个生效模型。 */
export function summarizeModel(model: CompanionModelView | undefined): ActiveSummary | null {
  if (model === undefined) return null;
  const connector =
    model.connectors.find((entry) => entry.id === model.desired.connectorId) ??
    model.connectors.find((entry) => entry.id === model.applied?.connectorId) ??
    null;
  const appliedConnector = model.connectors.find(
    (entry) => entry.id === model.applied?.connectorId,
  );
  const capabilities = connector?.capabilities;
  const verdict = checkVerdict(model);
  return {
    connectorLabel: connector?.label ?? '未选择连接器',
    modelLabel: appliedConnector?.model ?? connector?.model ?? '未选择',
    contextWindow: capabilities?.contextWindow ?? null,
    maxOutputTokens: capabilities?.maxOutputTokens ?? null,
    supportsImages: capabilities?.supportsImages ?? null,
    checkLabel: verdict.label,
    checkTone: verdict.tone,
    checkDetail: verdict.detail,
  };
}

export function ModelPage({
  companion,
  notify = () => undefined,
}: {
  companion: CompanionView;
  /** 保存、写密钥、删除都要给一句真实回执；旧调用可以不给。 */
  notify?: (message: string, tone: 'ok' | 'danger') => void;
}): JSX.Element {
  const state = companion.state;
  const snapshot = state?.snapshot ?? null;
  const model = snapshot?.model;
  const live = state?.phase === 'live';
  const connectionId = state?.connectionId ?? null;
  const targetKey = companionTargetKey(state) ?? connectionId;
  const [imageCatalogState, setImageCatalog] = useState<{
    targetKey: string | null;
    catalog: CompanionImageCatalog | null;
    error: string | null;
    refreshing: boolean;
    testing: boolean;
    test: ImageTestResult | null;
  } | null>(null);
  const imageTicket = useRef(0);
  const targetKeyRef = useRef(targetKey);
  /** 已经自动读过的那一个目标；失败也记下，免得每次渲染都再发一次请求。 */
  const autoReadFor = useRef<string | null>(null);

  useLayoutEffect(() => {
    targetKeyRef.current = targetKey;
    autoReadFor.current = null;
    setImageCatalog((current) => (current?.targetKey === targetKey ? current : null));
    return () => {
      imageTicket.current += 1;
    };
  }, [targetKey]);

  const imageState = imageCatalogState?.targetKey === targetKey ? imageCatalogState : null;
  const refreshing = imageState?.refreshing ?? false;
  const testing = imageState?.testing ?? false;
  const imageError = imageState?.error ?? null;
  const imageTest = imageState?.test ?? null;
  /**
   * 读一次目录。`probe` 是「测试连接」：同一次真实请求，额外量一次往返并给结论。
   *
   * 每次读取带自己的票据：换连接或后一次读取开始时，旧结果不再落到界面上。
   */
  const readImages = useCallback(
    async (probe: boolean): Promise<void> => {
      const capturedTarget = targetKey;
      if (targetKeyRef.current !== capturedTarget) return;
      const ticket = (imageTicket.current += 1);
      const current = () =>
        targetKeyRef.current === capturedTarget && imageTicket.current === ticket;
      const update = (
        error: string | null,
        busy: 'refresh' | 'test' | null,
        catalog?: CompanionImageCatalog,
        test?: ImageTestResult,
      ) =>
        setImageCatalog((previous) => ({
          targetKey: capturedTarget,
          catalog: catalog ?? (previous?.targetKey === capturedTarget ? previous.catalog : null),
          error,
          refreshing: busy === 'refresh',
          testing: busy === 'test',
          test: test ?? (previous?.targetKey === capturedTarget ? previous.test : null),
        }));
      const call = companion.readImageCatalog;
      if (call === undefined) {
        update('这台机器没有读取图像模型目录的通道。', null);
        return;
      }
      update(null, probe ? 'test' : 'refresh');
      const started = performance.now();
      try {
        const result = await call();
        if (!current()) return;
        if (!result.ok) {
          const reason = errorText(result.error) ?? '读取图像模型目录失败。';
          update(reason, null, undefined, probe ? { ok: false, text: reason } : undefined);
          return;
        }
        const elapsed = Math.round(performance.now() - started);
        const verdict = probe ? imageVerdict(result.value, elapsed) : undefined;
        update(null, null, result.value, verdict);
      } finally {
        if (current())
          setImageCatalog((previous) =>
            previous?.refreshing === true || previous?.testing === true
              ? { ...previous, refreshing: false, testing: false }
              : previous,
          );
      }
    },
    [companion.readImageCatalog, targetKey],
  );

  const images = imageState?.catalog ?? snapshot?.imageModels ?? null;

  // 连上但还没有图像目录时自动读一次；失败不再自动重试，只有换目标或手动刷新。
  useEffect(() => {
    if (!live || images !== null || targetKey === null) return;
    if (autoReadFor.current === targetKey) return;
    autoReadFor.current = targetKey;
    void readImages(false);
  }, [images, live, readImages, targetKey]);

  const summary = summarizeModel(model);

  return (
    <>
      <Card title="当前生效模型" testId="model-active-summary">
        {summary === null ? (
          <p className="row__desc" role="status">
            {state === null ? '连接 Agent 后可读取模型配置。' : 'Agent 尚未提供模型配置。'}
          </p>
        ) : (
          <>
            <div className="model-summary__grid">
              <SummaryItem label="连接器" value={summary.connectorLabel} />
              <SummaryItem label="激活模型" value={summary.modelLabel} mono />
              <SummaryItem
                label="上下文长度"
                value={
                  summary.contextWindow === null ? '未标注' : formatCount(summary.contextWindow)
                }
              />
              <SummaryItem
                label="最大输出"
                value={
                  summary.maxOutputTokens === null ? '未标注' : formatCount(summary.maxOutputTokens)
                }
              />
              <SummaryItem
                label="图片输入"
                value={
                  summary.supportsImages === null
                    ? '未标注'
                    : summary.supportsImages
                      ? '支持'
                      : '不支持'
                }
              />
              <SummaryItem label="最近校验" value={summary.checkLabel} tone={summary.checkTone} />
            </div>
            {summary.checkDetail === null ? null : (
              <p className="row__desc" role="status">
                {summary.checkDetail}
              </p>
            )}
          </>
        )}
      </Card>

      <Card title="Magpie 网关" testId="model-magpie-card">
        <TextModelSection companion={companion} />
        <div className="model-image" data-testid="model-magpie-image-select">
          <div className="model-image__head">
            <span className="field__label">图像生成模型</span>
            {images?.status === 'ready' ? <Status tone="ok">已同步</Status> : null}
          </div>
          <p className="row__desc">
            Agent 的图像生成模型，同步自本机 Magpie
            的「生图模型」配置，可在桌宠气泡、对话和技能中直接生图。
          </p>
          {imageError === null ? null : (
            <p className="field__error" role="alert">
              {imageError}
            </p>
          )}
          <ImageModelBody images={images} />
          {imageTest === null ? null : (
            <p
              className={imageTest.ok ? 'status' : 'field__error'}
              role={imageTest.ok ? 'status' : 'alert'}
              data-tone={imageTest.ok ? 'ok' : 'danger'}
              data-testid="model-magpie-image-test-result"
            >
              {imageTest.text}
            </p>
          )}
          <div className="model-image__actions">
            <Button
              size="small"
              icon={<Icon name="refresh" />}
              disabled={refreshing || testing || !live}
              data-testid="model-magpie-image-refresh"
              onClick={() => void readImages(false)}
            >
              {refreshing ? '读取中…' : '重新获取模型'}
            </Button>
            <Button
              size="small"
              disabled={refreshing || testing || !live}
              data-testid="model-magpie-image-test"
              onClick={() => void readImages(true)}
            >
              {testing ? '正在测试…' : '测试连接'}
            </Button>
          </div>
        </div>
      </Card>

      <ManualProvidersCard
        key={connectionId ?? 'disconnected'}
        companion={companion}
        notify={notify}
      />

      <p className="row__desc">
        {live
          ? '保存后由 Agent 立即采用；真实网络测试通过才算出结果。'
          : 'Agent 当前未连接：下面是上次读取的配置，改动要等重新连接后才能保存。'}
      </p>
    </>
  );
}

function imageHint(status: CompanionImageCatalog['status']): string {
  switch (status) {
    case 'unlinked':
      return '还没有连接 Magpie 网关：请先在 Magpie 中配置并启用图像模型，再回来重新获取。';
    case 'empty':
      return 'Magpie 网关里没有启用任何图像模型：请先在 Magpie 中配置/启用图像模型。';
    case 'invalid':
      return 'Magpie 返回的图像模型目录不合法：请检查 Magpie 配置后重新获取。';
    case 'ready':
      return '';
  }
}

/** 一次「测试连接」的结论：成功只说它真的验到了什么，失败给确切原因。 */
interface ImageTestResult {
  readonly ok: boolean;
  readonly text: string;
}

/** 只认已同步的目录；`status` 不是 ready 时没有「当前图像模型」可言。 */
function activeImageOf(images: CompanionImageCatalog): CompanionImageModelEntry | null {
  return (
    images.models.find((item) => item.id === images.defaultModelId) ?? images.models[0] ?? null
  );
}

function imageVerdict(images: CompanionImageCatalog, elapsedMs: number): ImageTestResult {
  if (images.status !== 'ready')
    return { ok: false, text: `连接失败：${imageHint(images.status)}` };
  const active = activeImageOf(images);
  if (active === null) return { ok: false, text: '连接失败：Magpie 没有返回可用的图像模型。' };
  return { ok: true, text: `连接正常 · ${active.label}（${elapsedMs} ms）` };
}

/**
 * 图像模型本体：只显示 Magpie 真正配置好的那一个。
 *
 * 名字用 Magpie 给的标签（例如 `GPT Image · ChatGPT`），ID 用等宽小字放在旁边——
 * 前者是用户在 Magpie 里认识的那个名字，后者才是排障时要核对的值。
 */
function ImageModelBody({ images }: { images: CompanionImageCatalog | null }): JSX.Element {
  if (images === null)
    return (
      <p className="row__desc" role="status">
        还没有读到图像模型目录，点「重新获取模型」再试。
      </p>
    );
  if (images.status !== 'ready')
    return (
      <p className="row__desc" role="status">
        {imageHint(images.status)}
      </p>
    );
  const active = activeImageOf(images);
  if (active === null)
    return (
      <p className="row__desc" role="status">
        Magpie 没有返回可用的图像模型。
      </p>
    );
  return (
    <div className="model-image__model" data-testid="model-magpie-image-active">
      <span className="model-image__name">{active.label}</span>
      <code className="model-image__id">{active.id}</code>
    </div>
  );
}

function SummaryItem({
  label,
  value,
  mono = false,
  tone,
}: {
  label: string;
  value: string;
  mono?: boolean;
  tone?: StatusTone;
}): JSX.Element {
  return (
    <div className="model-summary__item">
      <span className="model-summary__label">{label}</span>
      {tone === undefined ? (
        <span
          className={
            mono ? 'model-summary__value model-summary__value--mono' : 'model-summary__value'
          }
        >
          {value}
        </span>
      ) : (
        <Status tone={tone}>{value}</Status>
      )}
    </div>
  );
}

/** 千位分隔；不用 Intl，避免区域设置影响截图与断言。 */
export function formatCount(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
}
