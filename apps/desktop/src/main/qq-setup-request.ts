import {
  isLocalHostConsoleTarget,
  isOneBotId,
  makeError,
  type QQSetupBridge,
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

export async function handleQQSetupRequest(
  source: DemoRequestSource,
  action: Action,
  args: readonly unknown[],
  controller: Pick<QQSetupController, Action>,
): Promise<Result<QQSetupState | null>> {
  const management = action === 'saveManagementUrl' || action === 'openManagement';
  if (!isTrustedPetSource(source) || (management && source.role !== 'console'))
    return { ok: false, error: makeError('permission-denied', false) };
  try {
    if (action === 'getState')
      return args.length === 0 ? { ok: true, value: await controller.getState() } : invalid();
    if (args.length !== 1) return invalid();
    const checked = jsonPreflight(args[0]);
    const body = checked.ok ? record(checked.value) : null;
    if (!body) return invalid();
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
