import {
  isLocalHostConsoleTarget,
  isLocalHostSourceEnabledCommand,
  isLocalHostSourceTrustCommand,
  isOneBotId,
  isQQCredentialCommand,
  isQQExternalId,
  makeError,
  type JsonObject,
  type LocalHostSourceReview,
  type QQSetupBridge,
  type QQSetupOfficialCommand,
  type QQSetupState,
  type Result,
} from '@pet/contracts';
import { jsonPreflight } from '@pet/contracts/validation';
import { exactKeys, KernelFault, record } from '@pet/host-kernel';
import type { DemoRequestSource } from './demo-request.js';
import { isTrustedPetSource } from './ipc-request.js';
import { isQQSetupSelection, type QQSetupController } from './qq-setup.js';

type Action = Exclude<keyof QQSetupBridge, 'onChanged'>;
const revision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const invalid = (): Result<never> => ({ ok: false, error: makeError('invalid-input', false) });

function officialCommand(body: JsonObject): QQSetupOfficialCommand | null {
  const { hostId, bootId, expectedProgressRevision, kind, ...payload } = body;
  const target = { hostId, bootId };
  if (!isLocalHostConsoleTarget(target) || !revision(expectedProgressRevision)) return null;
  const base = { ...target, expectedProgressRevision };
  const { expectedConfigRevision, expectedCredentialVersion, value, appId } = payload;
  switch (kind) {
    case 'save-app-id':
      return exactKeys(payload, ['expectedConfigRevision', 'appId']) &&
        revision(expectedConfigRevision) &&
        isQQExternalId(appId)
        ? { ...base, kind, expectedConfigRevision, appId }
        : null;
    case 'set-secret': {
      const credential = {
        protocol: 'official',
        expectedRevision: expectedConfigRevision,
        expectedCredentialVersion,
        value,
      };
      return exactKeys(payload, ['expectedConfigRevision', 'expectedCredentialVersion', 'value']) &&
        typeof value === 'string' &&
        isQQCredentialCommand(credential)
        ? {
            ...base,
            kind,
            expectedConfigRevision: credential.expectedRevision,
            expectedCredentialVersion: credential.expectedCredentialVersion,
            value,
          }
        : null;
    }
    case 'set-enabled': {
      if (Object.hasOwn(payload, 'protocol')) return null;
      const enabled = { ...target, protocol: 'official', ...payload };
      if (!isLocalHostSourceEnabledCommand(enabled)) return null;
      return {
        ...base,
        kind,
        enabled: enabled.enabled,
        expectedControlRevision: enabled.expectedControlRevision,
        expectedConfigRevision: enabled.expectedConfigRevision,
        expectedCredentialVersion: enabled.expectedCredentialVersion,
      };
    }
    case 'trust':
    case 'allow': {
      if (!exactKeys(payload, ['expectedDigest', 'expectedPermissionEpoch'])) return null;
      const trust = { ...target, ...payload, protocol: 'official', trusted: true };
      return isLocalHostSourceTrustCommand(trust)
        ? {
            ...base,
            kind,
            expectedDigest: trust.expectedDigest,
            expectedPermissionEpoch: trust.expectedPermissionEpoch,
          }
        : null;
    }
    default:
      return null;
  }
}

export async function handleQQSetupRequest(
  source: DemoRequestSource,
  action: Action,
  args: readonly unknown[],
  controller: Pick<QQSetupController, Action> | null,
): Promise<Result<QQSetupState | LocalHostSourceReview | null>> {
  if (!isTrustedPetSource(source))
    return { ok: false, error: makeError('permission-denied', false) };
  if (!controller) return { ok: false, error: makeError('not-ready', false) };
  try {
    if (action === 'getState')
      return args.length === 0 ? { ok: true, value: await controller.getState() } : invalid();
    if (args.length !== 1) return invalid();
    const checked = jsonPreflight(args[0]);
    const body = checked.ok ? record(checked.value) : null;
    if (!body) return invalid();
    if (action === 'reviewOfficial') {
      const { expectedProgressRevision, ...target } = body;
      return isLocalHostConsoleTarget(target) && revision(expectedProgressRevision)
        ? {
            ok: true,
            value: await controller.reviewOfficial({ ...target, expectedProgressRevision }),
          }
        : invalid();
    }
    if (action === 'manageOfficial') {
      const command = officialCommand(body);
      if (!command) return invalid();
      await controller.manageOfficial(command);
      return { ok: true, value: null };
    }
    if (action === 'saveAccount') {
      const { expectedConfigRevision, expectedProgressRevision, accountId, ...target } = body;
      if (
        !isLocalHostConsoleTarget(target) ||
        !revision(expectedConfigRevision) ||
        !revision(expectedProgressRevision) ||
        !isOneBotId(accountId)
      )
        return invalid();
      await controller.saveAccount({
        ...target,
        expectedConfigRevision,
        expectedProgressRevision,
        accountId,
      });
      return { ok: true, value: null };
    }
    const { expectedRevision, selection, deferred, url } = body;
    if (!revision(expectedRevision)) return invalid();
    switch (action) {
      case 'prepare':
      case 'openManagement':
        if (!exactKeys(body, ['expectedRevision'])) return invalid();
        await controller[action]({ expectedRevision });
        break;
      case 'updateProgress':
        if (
          !exactKeys(body, ['selection', 'deferred', 'expectedRevision']) ||
          !isQQSetupSelection(selection) ||
          typeof deferred !== 'boolean'
        )
          return invalid();
        await controller.updateProgress({ selection, deferred, expectedRevision });
        break;
      case 'saveManagementUrl':
        if (
          !exactKeys(body, ['url', 'expectedRevision']) ||
          (url !== null && typeof url !== 'string')
        )
          return invalid();
        await controller.saveManagementUrl({ expectedRevision, url });
        break;
      default:
        return invalid();
    }
    return { ok: true, value: null };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof KernelFault ? error.error : makeError('unavailable', false),
    };
  }
}
