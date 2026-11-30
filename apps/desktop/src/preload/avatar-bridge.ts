import {
  DESKTOP_AVATAR_IPC,
  type DesktopAvatarBridge,
  type DesktopAvatarCatalog,
} from '@pet/contracts';
import { call, subscription, type Invoke } from './companion-bridge.js';

export function createDesktopAvatarBridge(
  invoke: Invoke,
  listen: (listener: () => void) => () => void,
): DesktopAvatarBridge {
  return Object.freeze({
    version: 1,
    list: call<DesktopAvatarCatalog>(invoke, DESKTOP_AVATAR_IPC.list, 0),
    importFolder: call<DesktopAvatarCatalog>(invoke, DESKTOP_AVATAR_IPC.importFolder, 0),
    importZip: call<DesktopAvatarCatalog>(invoke, DESKTOP_AVATAR_IPC.importZip, 0),
    remove: call<DesktopAvatarCatalog>(invoke, DESKTOP_AVATAR_IPC.remove, 1),
    openFolder: call<null>(invoke, DESKTOP_AVATAR_IPC.openFolder, 0),
    refresh: call<DesktopAvatarCatalog>(invoke, DESKTOP_AVATAR_IPC.refresh, 0),
    readRig: call<Uint8Array>(invoke, DESKTOP_AVATAR_IPC.readRig, 1),
    onChanged: subscription(listen),
  });
}
