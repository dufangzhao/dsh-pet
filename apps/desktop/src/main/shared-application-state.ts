import path from 'node:path';
import { FileConfigStore, KernelFault, type StoredConfig } from '@pet/host-kernel';
import { QQ_SETTINGS_PLUGIN_ID, SPEECH_FEATURE_PLUGIN_ID } from '@pet/contracts';
const optionalSources = new Set<string>([QQ_SETTINGS_PLUGIN_ID, SPEECH_FEATURE_PLUGIN_ID]);
const identity = { pluginId: 'host.application-state', instanceId: 'default' };
/** Keep optional-source opt-in beside the existing disabled roles, preserving other app fields. */
export class SharedApplicationState {
  private writes: Promise<void> = Promise.resolve();
  private constructor(
    private readonly store: FileConfigStore,
    private current: StoredConfig,
  ) {}
  static async create(directory: string): Promise<SharedApplicationState> {
    const store = new FileConfigStore(path.join(directory, 'host-settings'));
    let current = await store.read(identity);
    if (!current) {
      current = {
        format: 1,
        ...identity,
        schemaVersion: 1,
        revision: 1,
        data: { guideStep: 'welcome', completed: false, deferred: false, disabled: [] },
      };
      if (!(await store.compareAndSet(identity, null, current))) throw new KernelFault('conflict');
    }
    if (
      current.schemaVersion !== 1 ||
      !Array.isArray(current.data['disabled']) ||
      !current.data['disabled'].every((id) => typeof id === 'string')
    )
      throw new KernelFault('not-ready');
    const optional = current.data['optionalEnabled'];
    if (
      optional !== undefined &&
      (!Array.isArray(optional) ||
        !optional.every((id) => typeof id === 'string' && optionalSources.has(id)))
    )
      throw new KernelFault('not-ready');
    const trustRequired = current.data['trustRequired'];
    if (
      trustRequired !== undefined &&
      (!Array.isArray(trustRequired) || !trustRequired.every((id) => typeof id === 'string'))
    )
      throw new KernelFault('not-ready');
    return new SharedApplicationState(store, current);
  }
  disabled(id: string): boolean {
    return (
      (this.current.data['disabled'] as string[]).includes(id) ||
      (optionalSources.has(id) &&
        !((this.current.data['optionalEnabled'] ?? []) as string[]).includes(id))
    );
  }
  requiresTrust(pluginId: string): boolean {
    return ((this.current.data['trustRequired'] ?? []) as string[]).includes(pluginId);
  }
  requireTrust(pluginId: string): Promise<void> {
    return this.queue(() => this.write(pluginId, false, true));
  }
  record(pluginId: string, enabled: boolean): Promise<void> {
    return this.queue(() => this.write(pluginId, enabled, false));
  }
  private queue(write: () => Promise<void>): Promise<void> {
    const result = this.writes.then(write);
    this.writes = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  private async write(pluginId: string, enabled: boolean, requireTrust: boolean): Promise<void> {
    const disabled = new Set(this.current.data['disabled'] as string[]);
    const optional = new Set((this.current.data['optionalEnabled'] ?? []) as string[]);
    const trustRequired = new Set((this.current.data['trustRequired'] ?? []) as string[]);
    if (enabled) disabled.delete(pluginId);
    else disabled.add(pluginId);
    if (optionalSources.has(pluginId)) {
      if (enabled) optional.add(pluginId);
      else optional.delete(pluginId);
    }
    if (requireTrust) trustRequired.add(pluginId);
    else if (enabled) trustRequired.delete(pluginId);
    const next = {
      ...this.current,
      revision: this.current.revision + 1,
      data: {
        ...this.current.data,
        disabled: [...disabled].sort(),
        ...(optionalSources.has(pluginId) || this.current.data['optionalEnabled'] !== undefined
          ? { optionalEnabled: [...optional].sort() }
          : {}),
        ...(requireTrust || this.current.data['trustRequired'] !== undefined
          ? { trustRequired: [...trustRequired].sort() }
          : {}),
      },
    };
    if (JSON.stringify(next.data) === JSON.stringify(this.current.data)) return;
    if (!(await this.store.compareAndSet(identity, this.current.revision, next)))
      throw new KernelFault('conflict');
    this.current = next;
  }
}
