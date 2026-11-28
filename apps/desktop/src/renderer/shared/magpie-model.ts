import {
  COMPANION_MAGPIE_CONNECTOR_ID,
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

export function sameModelBinding(
  left: CompanionModelBindingView | null,
  right: CompanionModelBindingView | null,
): boolean {
  return (
    left !== null &&
    right !== null &&
    left.connectorId === right.connectorId &&
    left.configRevision === right.configRevision &&
    left.credentialVersion === right.credentialVersion
  );
}

export interface MagpieModelProof {
  readonly modelId: string;
  readonly binding: CompanionModelBindingView;
  readonly commandId: string;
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
