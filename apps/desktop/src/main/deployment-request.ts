import { makeError, type Result } from '@pet/contracts';
import type { DeploymentChoiceController, DeploymentTarget } from './deployment-choice.js';
import { isTrustedPetSource } from './ipc-request.js';
import type { DemoRequestSource } from './demo-request.js';

export type DeploymentAction = 'getDeploymentChoice' | 'setDeploymentChoice';

/**
 * Both trusted windows may read and save the answer: the pet asks on first run, and the
 * settings page shows the same value.
 */
export async function handleDeploymentRequest(
  source: DemoRequestSource,
  action: DeploymentAction,
  args: readonly unknown[],
  controller: DeploymentChoiceController,
): Promise<Result<unknown>> {
  if (!isTrustedPetSource(source))
    return { ok: false, error: makeError('permission-denied', false) };
  if (action === 'getDeploymentChoice')
    return args.length === 0
      ? controller.get()
      : { ok: false, error: makeError('invalid-input', false) };
  if (args.length !== 1 || (args[0] !== 'local' && args[0] !== 'remote'))
    return { ok: false, error: makeError('invalid-input', false) };
  return controller.set(args[0] as DeploymentTarget);
}
