/**
 * Agent 交互的中文标签与模型能力推导：桌宠与设置台共用同一份说法。
 *
 * 纯函数，零副作用：只做映射与投影，不读快照、不写配置、不猜服务端状态。
 * 预设派生直接复用 @pet/contracts，避免两边各写一份映射慢慢漂移。
 */
import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  COMPANION_MANUAL_CONNECTOR_ID,
  type AgentNetworkPolicy,
  type AgentPermissionPolicyView,
  type AgentPermissionPreset,
  type AgentPermissionPresetOrCustom,
  type AgentToolRiskTier,
  type CompanionMagpieCatalog,
  type CompanionMagpieSource,
  type CompanionModelConnectorView,
  type CompanionModelCredentialView,
  type CompanionModelSaveCommand,
  type CompanionModelView,
  type JsonObject,
  type ManualProviderProfile,
} from '@pet/contracts';

import type { StatusTone } from './companion-state.js';

/** 工具名 → [活动条动词, 审批卡类型标签]。 */
const TOOL_LABELS: Readonly<Record<string, readonly [activity: string, approval: string]>> = {
  fs_read: ['读取文件', '读取文件'],
  fs_list: ['查看目录', '查看目录'],
  fs_search: ['搜索文件', '搜索文件'],
  fs_write: ['写入文件', '写入文件'],
  fs_edit: ['编辑文件', '编辑文件'],
  shell_exec: ['执行命令', '执行命令'],
  web_fetch: ['联网获取', '网络请求'],
  skill_read: ['加载技能', '加载技能'],
  image_generate: ['生成图像', '图像生成'],
  avatar_validate: ['校验形象', '校验形象包'],
  avatar_install: ['安装形象', '安装形象包'],
  model_list: ['查询模型', '查询对话模型'],
  model_switch: ['切换模型', '切换对话模型'],
  workspace_info: ['查看工作区', '查看工作区'],
  workspace_request_change: ['申请更换工作区', '更换工作区'],
};

/** 活动条与聊天页的动词（执行中/已完成都用它）。 */
export function agentToolActivity(toolName: string): string {
  return TOOL_LABELS[toolName]?.[0] ?? toolName;
}

/** 审批卡与审计表的工具类型标签：宁可显示原始 ID，也不编一个假名字。 */
export function agentToolLabel(toolName: string): string {
  return TOOL_LABELS[toolName]?.[1] ?? toolName;
}

export type AgentRiskLevel = 'low' | 'medium' | 'high' | 'critical';

export interface AgentRiskView {
  readonly tier: AgentToolRiskTier;
  readonly label: string;
  readonly level: AgentRiskLevel;
  readonly tone: StatusTone;
  /** 一句话说明这次操作会触碰什么边界。 */
  readonly detail: string;
}

const RISK: Readonly<
  Record<
    AgentToolRiskTier,
    { label: string; level: AgentRiskLevel; tone: StatusTone; detail: string }
  >
> = {
  'read-workspace': {
    label: '工作区读取',
    level: 'low',
    tone: 'muted',
    detail: '只读取工作区内的文件。',
  },
  'write-workspace': {
    label: '工作区变更',
    level: 'medium',
    tone: 'warn',
    detail: '会修改工作区内的文件。',
  },
  'exec-workspace': {
    label: '工作区命令',
    level: 'high',
    tone: 'danger',
    detail: '会在工作区内执行命令。',
  },
  network: {
    label: '网络请求',
    level: 'high',
    tone: 'danger',
    detail: '会向工作区外的地址发起网络请求。',
  },
  'host-effect': {
    label: '宿主影响',
    level: 'high',
    tone: 'danger',
    detail: '会影响这台机器上的其它程序或设置。',
  },
  'read-outside': {
    label: '越界读取',
    level: 'critical',
    tone: 'danger',
    detail: '会读取工作区之外的路径。',
  },
  'write-outside': {
    label: '越界写入',
    level: 'critical',
    tone: 'danger',
    detail: '会写入工作区之外的路径。',
  },
  'exec-outside': {
    label: '越界命令',
    level: 'critical',
    tone: 'danger',
    detail: '会在工作区之外执行命令。',
  },
};

export function agentRiskView(tier: AgentToolRiskTier): AgentRiskView {
  const entry = RISK[tier];
  return { tier, ...entry };
}

export const AGENT_VISIBLE_PRESETS = ['workspace-ask', 'workspace-auto', 'full-access'] as const;

export interface AgentPresetView {
  readonly id: (typeof AGENT_VISIBLE_PRESETS)[number];
  readonly label: string;
  readonly shortLabel: string;
  readonly detail: string;
  readonly risky: boolean;
}

const PRESETS: Readonly<
  Record<AgentPermissionPreset, Omit<AgentPresetView, 'id'> & { capsule: string }>
> = {
  'safe-readonly': {
    label: '只读安全',
    shortLabel: '只读安全',
    detail: '仅自动读取工作区文件，写文件与命令前一律询问。',
    capsule: '只读 · 需询问',
    risky: false,
  },
  'workspace-ask': {
    label: '工作区协作（推荐）',
    shortLabel: '协作',
    detail: '限制在工作区内操作，写入与命令执行前逐次询问。',
    capsule: '工作区 · 需询问',
    risky: false,
  },
  'workspace-auto': {
    label: '工作区自动',
    shortLabel: '自动',
    detail: '工作区内常规读写自动放行，受限命令仍需确认。',
    capsule: '工作区 · 自动',
    risky: false,
  },
  'full-access': {
    label: '完整权限',
    shortLabel: '完整权限',
    detail: '允许访问工作区外路径与系统命令，需二次确认开启。',
    capsule: '完整权限',
    risky: true,
  },
};

export function agentPresetViews(): readonly AgentPresetView[] {
  return AGENT_VISIBLE_PRESETS.map((id) => {
    const { label, shortLabel, detail, risky } = PRESETS[id];
    return { id, label, shortLabel, detail, risky };
  });
}

export function agentPresetLabel(preset: AgentPermissionPresetOrCustom): string {
  return preset === 'custom' ? '自定义' : PRESETS[preset].label;
}

/** 输入框顶部的权限胶囊：一眼看出边界与审批强度。 */
export function agentPresetCapsuleLabel(
  policy: Pick<AgentPermissionPolicyView, 'preset'> | null,
): string {
  if (policy === null) return '权限未知';
  return policy.preset === 'custom' ? '自定义' : PRESETS[policy.preset].capsule;
}

/** 高风险态：完整路径，或永不询问审批。 */
export function agentPolicyIsRisky(
  policy: Pick<AgentPermissionPolicyView, 'scope' | 'approval'> | null,
): boolean {
  return policy !== null && (policy.scope === 'full-access' || policy.approval === 'never');
}

export const AGENT_NETWORK_LABELS: Readonly<Record<AgentNetworkPolicy, string>> = {
  deny: '禁止',
  ask: '联网前询问',
  allow: '允许',
};

export const AGENT_NETWORK_OPTIONS = ['deny', 'allow'] as const;

export interface ActiveModelView {
  readonly connectorId: string;
  readonly modelId: string;
  /** 手动供应商的 id；Magpie 没有这一层。 */
  readonly providerId?: string;
  readonly label: string;
  readonly sourceLabel: string;
  readonly supportsImages: boolean;
}

/**
 * 当前真正生效的模型。
 *
 * 只认 applied 绑定所指向的连接器：desired 说「想用哪个」，applied 才是「现在在用哪个」。
 * 脚本模式或还没应用任何模型时返回 null，界面据此显示未配置而不是编一个模型名。
 */
export function activeModelView(view: CompanionModelView | undefined): ActiveModelView | null {
  if (view === undefined) return null;
  const applied = view.applied;
  if (applied === null) return null;
  if (view.desired.mode !== 'model') return null;
  const connector = view.connectors.find((entry) => entry.id === applied.connectorId);
  if (connector === undefined || connector.model === null || connector.model === '') return null;
  const providerId = applied.providerId ?? connector.manual?.activeProviderId ?? null;
  return {
    connectorId: connector.id,
    modelId: applied.modelId ?? connector.model,
    ...(providerId === null ? {} : { providerId }),
    label: connector.model,
    sourceLabel: connectorSourceLabel(view, connector.id),
    supportsImages: connector.capabilities?.supportsImages === true,
  };
}

/** 一行可读的模型名：脚本模式与没应用模型一样，都说「未配置模型」。 */
export function activeModelLabel(view: CompanionModelView | undefined): string {
  return activeModelView(view)?.label ?? '未配置模型';
}

/** 未知能力按不支持处理：宁可提示图片不会被读取，也不假装模型看见了。 */
export function activeModelSupportsImages(view: CompanionModelView | undefined): boolean {
  return activeModelView(view)?.supportsImages === true;
}

function connectorSourceLabel(view: CompanionModelView, connectorId: string): string {
  if (connectorId === COMPANION_MAGPIE_CONNECTOR_ID) return 'Magpie';
  if (connectorId === COMPANION_MANUAL_CONNECTOR_ID) {
    const manual = view.connectors.find((entry) => entry.id === connectorId)?.manual;
    const provider = manual?.providers.find((entry) => entry.id === manual.activeProviderId);
    return provider?.label ?? '自定义供应商';
  }
  return view.connectors.find((entry) => entry.id === connectorId)?.label ?? '模型连接';
}

export interface SwitchableModel {
  readonly connectorId: string;
  readonly modelId: string;
  readonly label: string;
  readonly source: 'magpie' | 'manual';
  readonly sourceLabel: string;
  readonly supportsImages: boolean;
  readonly active: boolean;
  readonly providerId?: string;
  /** 手动供应商的密钥来自哪里；没配密钥的供应商不会出现在列表里。 */
  readonly credentialSource?: CompanionModelCredentialView['source'];
  readonly catalogRevision?: string;
  readonly magpieSource?: CompanionMagpieSource;
}

/** 凭据来源的中文说法：`stored` 是写进本机凭据代理的那一份，不回显明文。 */
export function credentialSourceLabel(source: CompanionModelCredentialView['source']): string {
  switch (source) {
    case 'stored':
      return '已加密保存';
    case 'memory':
      return '本次会话有效';
    case 'environment':
      return '来自环境变量';
    case 'local-client-id':
      return '本机客户端标识';
    case 'not-required':
      return '免 Key';
    case 'none':
      return '未设置 Key';
  }
}

/**
 * 这条连接里的手动供应商现在能不能真的切过去。
 *
 * 缺必需 API Key 的供应商切过去只会把正常 Agent 弄坏，所以干脆不列成可选项。
 */
function providerReady(
  connector: CompanionModelConnectorView,
  provider: ManualProviderProfile,
): boolean {
  if (provider.authMode === 'none') return true;
  return connector.providerCredentials?.[provider.id]?.available === true;
}

/**
 * 合并当前可切换的模型：Magpie 目录（需要调用方真实读到的那一份）+ 已保存的自定义供应商模型。
 *
 * 目录为空或没读到时只列出手动供应商已保存的模型，不靠猜测补一个「可用模型」。
 * 选中态按 `(connectorId, providerId, modelId)` 三元组判定：两家都提供 `gpt-4o` 时，
 * 只有当前生效的那一家被标成当前项，另一家仍可点击切换。
 */
export function availableSwitchableModels(
  view: CompanionModelView | undefined,
  catalog?: CompanionMagpieCatalog | null,
): readonly SwitchableModel[] {
  if (view === undefined || view.desired.mode !== 'model') return [];
  const active = activeModelView(view);
  const models: SwitchableModel[] = [];
  const magpie = view.connectors.find((entry) => entry.id === COMPANION_MAGPIE_CONNECTOR_ID);
  const isActiveMagpie = (modelId: string): boolean =>
    active !== null &&
    active.connectorId === COMPANION_MAGPIE_CONNECTOR_ID &&
    active.modelId === modelId;
  if (catalog !== undefined && catalog !== null && catalog.status === 'ready') {
    const revision = catalog.revision;
    if (revision !== null) {
      for (const model of catalog.models) {
        models.push({
          connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
          modelId: model.id,
          label: model.label || model.id,
          source: 'magpie',
          sourceLabel: 'Magpie',
          supportsImages: model.capabilities?.supportsImages === true,
          active: isActiveMagpie(model.id),
          catalogRevision: revision,
          ...(catalog.source === undefined ? {} : { magpieSource: catalog.source }),
        });
      }
    }
  } else if (
    active !== null &&
    active.connectorId === COMPANION_MAGPIE_CONNECTOR_ID &&
    magpie !== undefined
  ) {
    // 目录没读到时至少标出「现在用的是哪一个」，不给切换入口。
    models.push({
      connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
      modelId: active.modelId,
      label: active.label,
      source: 'magpie',
      sourceLabel: 'Magpie',
      supportsImages: active.supportsImages,
      active: true,
    });
  }
  const manual = view.connectors.find((entry) => entry.id === COMPANION_MANUAL_CONNECTOR_ID);
  for (const provider of manual?.manual?.providers ?? []) {
    if (manual === undefined || !providerReady(manual, provider)) continue;
    const credentialSource = manual.providerCredentials?.[provider.id]?.source;
    for (const model of provider.models) {
      models.push({
        connectorId: COMPANION_MANUAL_CONNECTOR_ID,
        modelId: model.id,
        label: model.label || model.id,
        source: 'manual',
        sourceLabel: provider.label,
        supportsImages: model.supportsImages === true,
        active:
          active !== null &&
          active.connectorId === COMPANION_MANUAL_CONNECTOR_ID &&
          active.providerId === provider.id &&
          active.modelId === model.id,
        providerId: provider.id,
        ...(credentialSource === undefined ? {} : { credentialSource }),
      });
    }
  }
  return models;
}

/** 这些数据本来就从服务端读回，序列化只是把类型对齐到 JsonObject，不改内容。 */
function asJsonObject(value: unknown): JsonObject {
  return value as JsonObject;
}

/**
 * 点击某个模型后要提交的保存命令；前置数据不齐时返回 null，调用方据此禁用而不是猜。
 *
 * 与设置台走同一条 CAS：expectedProfileRevision / expectedConfigRevision 都取当下视图里的版本。
 */
export function modelSwitchCommand(
  view: CompanionModelView,
  choice: SwitchableModel,
  commandId: string,
): CompanionModelSaveCommand | null {
  const connector = view.connectors.find((entry) => entry.id === choice.connectorId);
  if (connector === undefined) return null;
  if (choice.source === 'magpie') {
    if (choice.catalogRevision === undefined) return null;
    return {
      commandId,
      expectedProfileRevision: view.profileRevision,
      connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
      expectedConfigRevision: connector.configRevision,
      mode: 'model',
      magpie: {
        catalogRevision: choice.catalogRevision,
        modelId: choice.modelId,
        ...(choice.magpieSource === undefined ? {} : { source: choice.magpieSource }),
      },
    };
  }
  const manual = connector.manual;
  const provider = manual?.providers.find((entry) => entry.id === choice.providerId);
  if (manual === undefined || manual === null || provider === undefined) return null;
  return {
    commandId,
    expectedProfileRevision: view.profileRevision,
    connectorId: COMPANION_MANUAL_CONNECTOR_ID,
    expectedConfigRevision: connector.configRevision,
    mode: 'model',
    config: asJsonObject({
      providers: manual.providers,
      activeProviderId: provider.id,
      activeModelId: choice.modelId,
    }),
  };
}
