import {
  isAvatarId,
  makeError,
  type DESKTOP_AVATAR_IPC,
  type DesktopAvatarCatalog,
  type Result,
} from '@pet/contracts';
import type { AvatarRegistry } from './avatar-registry.js';
import { isTrustedPetSource, type RequestSource } from './ipc-request.js';

export type DesktopAvatarAction = Exclude<keyof typeof DESKTOP_AVATAR_IPC, 'changed'>;

interface AvatarRequestPorts {
  select(kind: 'folder' | 'zip'): Promise<string | undefined>;
  open(directory: string): Promise<string>;
  stillTrusted(): boolean;
}

export async function handleAvatarRequest(
  source: RequestSource,
  action: DesktopAvatarAction,
  args: readonly unknown[],
  registry: AvatarRegistry,
  ports: AvatarRequestPorts,
): Promise<Result<DesktopAvatarCatalog | Uint8Array | null>> {
  const denied = () => ({ ok: false as const, error: makeError('permission-denied') });
  const shared = action === 'list' || action === 'refresh' || action === 'readRig';
  if (!isTrustedPetSource(source) || (!shared && source.role !== 'console')) return denied();

  const invalid = () => ({ ok: false as const, error: makeError('invalid-input') });
  try {
    if (action === 'remove' || action === 'readRig') {
      const id = args[0];
      if (args.length !== 1 || !isAvatarId(id)) return invalid();
      if (action === 'remove') return registry.remove(id);
      const result = await registry.readRig(id);
      return ports.stillTrusted() ? result : denied();
    }
    if (args.length !== 0) return invalid();
    switch (action) {
      case 'list':
        return { ok: true, value: registry.list() };
      case 'refresh':
        return registry.refresh();
      case 'openFolder': {
        const directory = await registry.ensureUserDirectory();
        if (!ports.stillTrusted()) return denied();
        const error = await ports.open(directory);
        return error ? { ok: false, error: makeError('unavailable') } : { ok: true, value: null };
      }
      case 'importFolder':
      case 'importZip': {
        const kind = action === 'importFolder' ? 'folder' : 'zip';
        const selected = await ports.select(kind);
        if (!ports.stillTrusted()) return denied();
        if (selected === undefined) return { ok: false, error: makeError('cancelled') };
        return kind === 'folder' ? registry.importFolder(selected) : registry.importZip(selected);
      }
    }
  } catch {
    return { ok: false, error: makeError('unavailable') };
  }
}
