import { makeError, type Result } from '@pet/contracts';
import { jsonPreflight } from '@pet/contracts/validation';
import { exactKeys, record } from '@pet/host-kernel';
import type { DesktopCompanionController } from './companion-client-controller.js';
import type { DeploymentChoiceController } from './deployment-choice.js';
import { isTrustedPetSource, type RequestSource } from './ipc-request.js';

export type DeploymentAction =
  | 'getDeploymentChoice'
  | 'setDeploymentChoice'
  | 'completeAgentSetup'
  | 'completeLocalWorkspaceSetup'
  | 'completeLocalVoiceSetup';
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);

/**
 * Both trusted windows may read and save the answer: the pet asks on first run, and the
 * settings page shows the same value.
 */
export async function handleDeploymentRequest(
  source: RequestSource,
  action: DeploymentAction,
  args: readonly unknown[],
  controller: DeploymentChoiceController,
  companion?: Pick<
    DesktopCompanionController,
    'verifyAgentSetup' | 'verifyLocalWorkspaceSetup' | 'verifyLocalVoiceSetup'
  >,
): Promise<Result<unknown>> {
  if (!isTrustedPetSource(source))
    return { ok: false, error: makeError('permission-denied', false) };
  if (action === 'getDeploymentChoice')
    return args.length === 0
      ? controller.get()
      : { ok: false, error: makeError('invalid-input', false) };
  const invalid = { ok: false, error: makeError('invalid-input', false) } as const;
  if (args.length !== 1) return invalid;
  if (action === 'setDeploymentChoice')
    return args[0] === 'local' || args[0] === 'remote' ? controller.set(args[0]) : invalid;
  const checked = jsonPreflight(args[0]);
  const body = checked.ok ? record(checked.value) : null;
  if (!body) return invalid;
  const { connectionId, commandId, expectedWorkspaceRoot } = body;
  if (!id(connectionId)) return invalid;
  if (
    !exactKeys(body, ['connectionId']) &&
    !(
      action === 'completeAgentSetup' &&
      exactKeys(body, ['connectionId', 'commandId']) &&
      id(commandId)
    ) &&
    !(
      action === 'completeLocalWorkspaceSetup' &&
      exactKeys(body, ['connectionId', 'expectedWorkspaceRoot']) &&
      typeof expectedWorkspaceRoot === 'string' &&
      expectedWorkspaceRoot.trim().length > 0
    )
  )
    return invalid;
  if (!companion) return { ok: false, error: makeError('not-ready', false) };
  if (action === 'completeLocalWorkspaceSetup')
    return controller.completeLocalWorkspaceSetup(() =>
      companion.verifyLocalWorkspaceSetup({
        connectionId,
        ...(typeof expectedWorkspaceRoot === 'string' ? { expectedWorkspaceRoot } : {}),
      }),
    );
  if (action === 'completeLocalVoiceSetup')
    return controller.completeLocalVoiceSetup(() =>
      companion.verifyLocalVoiceSetup({ connectionId }),
    );
  return controller.complete(
    { connectionId, ...(typeof commandId === 'string' ? { commandId } : {}) },
    (input, mode) => companion.verifyAgentSetup(input, mode),
  );
}
