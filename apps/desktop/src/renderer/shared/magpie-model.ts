import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  COMPANION_MANUAL_CONNECTOR_ID,
  type CompanionMagpieSource,
  type CompanionModelBindingView,
  type CompanionModelView,
  type DesktopCompanionState,
} from '@pet/contracts';

export function isLiveLocalAgent(state: DesktopCompanionState | null): boolean {
  return (
    state?.source === 'ready' &&
    state.mode === 'local-host' &&
    state.localAgent.phase === 'running' &&
    state.phase === 'live' &&
    state.connectionId !== null
  );
}

export function magpieConnector(view: CompanionModelView | undefined) {
  return view?.connectors.find(({ id }) => id === COMPANION_MAGPIE_CONNECTOR_ID);
}

export function magpieSource(entry: {
  readonly source?: CompanionMagpieSource;
}): CompanionMagpieSource {
  return entry.source ?? 'handoff';
}

export function appliedMagpieBinding(
  view: CompanionModelView | undefined,
  modelId: string,
): CompanionModelBindingView | null {
  const connector = magpieConnector(view);
  const binding = view?.applied;
  return view?.enabled &&
    view.desired.mode === 'model' &&
    view.desired.connectorId === COMPANION_MAGPIE_CONNECTOR_ID &&
    connector?.magpie?.available === true &&
    connector.model === modelId &&
    binding?.connectorId === connector.id &&
    binding.configRevision === connector.configRevision &&
    binding.credentialVersion === connector.credential.version
    ? binding
    : null;
}

/**
 * 两条绑定是否指同一个模型。
 *
 * 同一个 `modelId` 可以由不同供应商提供，所以除了连接器与版本，
 * 还必须比对 `providerId` / `modelId`，否则换供应商会被当成同一次切换。
 */
export function sameModelBinding(
  left: CompanionModelBindingView | null,
  right: CompanionModelBindingView | null,
): boolean {
  return (
    left !== null &&
    right !== null &&
    left.connectorId === right.connectorId &&
    left.configRevision === right.configRevision &&
    left.credentialVersion === right.credentialVersion &&
    (left.providerId ?? null) === (right.providerId ?? null) &&
    (left.modelId ?? null) === (right.modelId ?? null)
  );
}

export interface ModelSetupProof {
  readonly commandId: string;
  readonly binding: CompanionModelBindingView;
  /** Magpie 选择器用它确认「测的就是刚选中的那个模型」。 */
  readonly modelId?: string;
}

export type MagpieModelProof = ModelSetupProof & { readonly modelId: string };

/**
 * 当前生效模型是否已经通过一次真实网络测试。
 *
 * 只认 applied 绑定本身：desired 换了、enabled 关了、测试证据是 synthetic，都不算通过。
 * Magpie 与手动自定义供应商走同一条判定——Step 2 的收口不该因为供应商类型而分叉。
 */
export function verifiedModelProof(view: CompanionModelView | undefined): ModelSetupProof | null {
  if (view === undefined) return null;
  const applied = view.applied;
  const check = view.check;
  if (applied === null || !view.enabled) return null;
  if (view.desired.mode !== 'model' || view.desired.connectorId !== applied.connectorId)
    return null;
  if (
    applied.connectorId !== COMPANION_MAGPIE_CONNECTOR_ID &&
    applied.connectorId !== COMPANION_MANUAL_CONNECTOR_ID
  )
    return null;
  if (
    check?.state !== 'verified' ||
    check.evidence !== 'network' ||
    check.commandId === null ||
    !sameModelBinding(check.binding, applied)
  )
    return null;
  return { commandId: check.commandId, binding: applied };
}

/** 这份证明是否仍然成立：命令、绑定与当前 applied 三者必须对得上。 */
export function verifiesModelProof(
  view: CompanionModelView | undefined,
  proof: ModelSetupProof,
): boolean {
  if (view === undefined) return false;
  const applied = view.applied;
  const check = view.check;
  return (
    applied !== null &&
    view.enabled &&
    view.desired.mode === 'model' &&
    view.desired.connectorId === applied.connectorId &&
    sameModelBinding(proof.binding, applied) &&
    check.state === 'verified' &&
    check.evidence === 'network' &&
    check.commandId === proof.commandId &&
    sameModelBinding(check.binding, applied)
  );
}

export function verifiesMagpieModel(
  view: CompanionModelView | undefined,
  proof: MagpieModelProof,
): boolean {
  const check = view?.check;
  return (
    sameModelBinding(appliedMagpieBinding(view, proof.modelId), proof.binding) &&
    check?.state === 'verified' &&
    check.evidence === 'network' &&
    check.commandId === proof.commandId &&
    sameModelBinding(check.binding, proof.binding)
  );
}
