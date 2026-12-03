import {
  makeError,
  type ConsolePluginChange,
  type ConsoleSnapshot,
  type KernelError,
  type Result,
} from '@pet/contracts';
import { jsonPreflight } from '@pet/contracts/validation';
import { ownerFrom, record, exactKeys } from '@pet/host-kernel';
import type { DesktopHost } from './desktop-host.js';
import { isTrustedPetSource, type PetRequestSource } from './ipc-request.js';
const fail = (code: Parameters<typeof makeError>[0]): Result<never> => ({
  ok: false,
  error: makeError(code, false),
});
export class ConsolePluginRequests {
  readonly #pending = new Set<string>();
  constructor(
    private readonly host: Pick<DesktopHost, 'manager' | 'configs'>,
    private readonly snapshot: () => ConsoleSnapshot,
    private readonly adopted?: (pluginId: string, enabled: boolean) => Promise<void>,
  ) {}
  async handle(
    source: PetRequestSource,
    args: readonly unknown[],
    isCurrent?: () => Promise<boolean>,
  ): Promise<Result<ConsolePluginChange>> {
    if (!isTrustedPetSource(source)) return fail('permission-denied');
    if (args.length !== 1) return fail('invalid-input');
    try {
      const safe = jsonPreflight(args[0]);
      const request = safe.ok ? record(safe.value) : null;
      if (!request || !exactKeys(request, ['owner', 'action'])) return fail('invalid-input');
      const owner = ownerFrom(request['owner']),
        action = request['action'];
      if (!owner || !['enable', 'disable', 'uninstall'].includes(action as string))
        return fail('invalid-input');
      const identity = { pluginId: owner.pluginId, instanceId: owner.instanceId };
      const current = this.host.manager.get(identity);
      const reply = (operationError: KernelError | null): Result<ConsolePluginChange> => ({
        ok: true,
        value: { snapshot: this.snapshot(), operationError },
      });
      if (!current || current.owner.generation !== owner.generation)
        return reply(makeError('stale-owner', false));
      if (action !== 'enable' && current.protected)
        return reply(makeError('permission-denied', false));
      const key = JSON.stringify([owner.pluginId, owner.instanceId]);
      if (this.#pending.has(key)) return reply(makeError('rate-limited', false));
      this.#pending.add(key);
      try {
        let outcome: Result<unknown>;
        if (action === 'enable') {
          const lifetime = this.host.manager.ownerSignal(owner);
          const config = await this.host.configs.get(identity);
          if ((isCurrent && !(await isCurrent())) || !lifetime || lifetime.aborted)
            return reply(makeError('stale-owner', false));
          outcome = config.ok
            ? await this.host.manager.enable(identity, config.value.data)
            : config;
        } else {
          if (isCurrent && !(await isCurrent())) return reply(makeError('stale-owner', false));
          if (action === 'disable') outcome = await this.host.manager.disable(identity);
          else outcome = await this.host.manager.uninstall(identity);
        }
        let error = outcome.ok ? null : outcome.error;
        const after = this.host.manager.get(identity);
        // The manager can set desiredActive before trust and permission checks finish.
        if (
          action === 'enable' &&
          (error?.code === 'permission-denied' ||
            (after?.state === 'unready' && after.reason?.code === 'permission-denied'))
        )
          return reply(makeError('permission-denied', false));
        // Failure can follow adopted desired state (e.g. pending_restart during stop).
        // Conversely an outer reply or an unchanged default false is not an adopted intent.
        const changed =
          after &&
          (after.owner.generation !== current.owner.generation ||
            after.state !== current.state ||
            after.desiredActive !== current.desiredActive);
        const desired = action === 'enable';
        // Kernel remove reports unavailable only after its adopted stop and failed removal.
        const removalFailedAfterStop =
          action === 'uninstall' &&
          !outcome.ok &&
          outcome.error.code === 'unavailable' &&
          after?.state === 'disabled';
        const adopted = after
          ? after.desiredActive === desired && (outcome.ok || changed || removalFailedAfterStop)
          : action === 'uninstall' && outcome.ok;
        if (adopted) {
          try {
            await this.adopted?.(identity.pluginId, desired);
          } catch {
            const latest = this.host.manager.get(identity);
            if (
              changed &&
              latest?.owner.generation === after?.owner.generation &&
              latest?.state === after?.state
            ) {
              if (action === 'enable') await this.host.manager.disable(identity);
              else if (
                (action === 'disable' || removalFailedAfterStop) &&
                current.state === 'active' &&
                latest?.state === 'disabled'
              )
                await this.host.manager.enable(identity);
            }
            return reply(makeError('unavailable', false));
          }
        }
        if (
          outcome.ok &&
          action !== 'uninstall' &&
          after?.state !== (action === 'enable' ? 'active' : 'disabled')
        )
          error = after?.reason ?? makeError('not-ready', false);
        return reply(error);
      } catch {
        return reply(makeError('unavailable', false));
      } finally {
        this.#pending.delete(key);
      }
    } catch {
      return fail('unavailable');
    }
  }
}
