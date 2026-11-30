import type { WebContents, WebFrameMain } from 'electron';
import {
  isPetState,
  PET_IPC,
  PET_WALK_MAX_SPEED,
  type PetCursorPoint,
  type PetGazeVector,
  type PetReply,
  type PetSnapshot,
  type PetState,
  type PetWalkTarget,
} from '@pet/contracts';

export interface PetRequestSource {
  senderId: number;
  expectedId: number;
  mainFrame: boolean;
  frameUrl: string;
  expectedUrl: string;
}
/** A trusted Pet or console frame; each request handler narrows it to the roles it serves. */
export interface RequestSource extends PetRequestSource {
  readonly role: 'pet' | 'console';
}
type RequestContents = Pick<WebContents, 'id' | 'isDestroyed'>;
type RequestFrame = Pick<WebFrameMain, 'url'>;
type RequestWindow = {
  isDestroyed(): boolean;
  readonly webContents: RequestContents & { readonly mainFrame: RequestFrame };
};

export function sendPetCursor(
  contents: Pick<WebContents, 'getURL' | 'send'> | undefined,
  petUrl: string,
  point: PetCursorPoint,
): void {
  if (contents?.getURL() === petUrl) contents.send(PET_IPC.cursor, point);
}

export function sendPetGaze(
  contents: Pick<WebContents, 'getURL' | 'send'> | undefined,
  petUrl: string,
  gaze: PetGazeVector | null,
): void {
  if (contents?.getURL() === petUrl) contents.send(PET_IPC.gaze, gaze);
}

export function readPetRequestSource(
  event: { readonly sender: RequestContents; readonly senderFrame: RequestFrame | null },
  target: RequestWindow | undefined,
  expectedUrl: string,
): { source: PetRequestSource; frame: object | null } {
  const denied = {
    source: { senderId: -1, expectedId: -1, mainFrame: false, frameUrl: '', expectedUrl },
    frame: null,
  };
  try {
    if (!target || target.isDestroyed()) return denied;
    const contents = target.webContents;
    const sender = event.sender;
    if (contents !== sender || contents.isDestroyed()) return denied;
    const frame = event.senderFrame;
    if (!frame || frame !== contents.mainFrame) return denied;
    const id = contents.id;
    return {
      source: { senderId: id, expectedId: id, mainFrame: true, frameUrl: frame.url, expectedUrl },
      frame,
    };
  } catch (error) {
    // An IPC already queued by Electron can arrive after its native window or frame is gone.
    if (
      error instanceof Error &&
      (error.message === 'Object has been destroyed' ||
        error.message === 'Render frame was disposed before WebFrameMain could be accessed')
    )
      return denied;
    throw error;
  }
}

export interface PetActions {
  getSnapshot(): PetSnapshot;
  setInteraction(value: boolean): void;
  beginDrag(): void;
  endDrag(): void;
  walkTo(target: PetWalkTarget, speedPxPerSec?: number): void;
  stopWalk(): void;
  setState(value: PetState): void;
  quit(): void;
}
export function isTrustedPetSource(source: PetRequestSource): boolean {
  return (
    source.senderId === source.expectedId &&
    source.mainFrame &&
    source.expectedUrl.startsWith('file:') &&
    source.frameUrl === source.expectedUrl
  );
}
export function handlePetRequest(
  source: PetRequestSource,
  channel: string,
  args: readonly unknown[],
  actions: PetActions,
): PetReply<PetSnapshot | null> {
  if (!isTrustedPetSource(source)) return { ok: false, error: 'untrusted-sender' };
  const invalid = (): PetReply<never> => ({ ok: false, error: 'invalid-request' });
  try {
    switch (channel) {
      case PET_IPC.snapshot:
        if (args.length !== 0) return invalid();
        break;
      case PET_IPC.interaction:
        if (args.length !== 1 || typeof args[0] !== 'boolean') return invalid();
        actions.setInteraction(args[0]);
        break;
      case PET_IPC.dragStart:
        if (args.length !== 0) return invalid();
        actions.beginDrag();
        break;
      case PET_IPC.dragEnd:
        if (args.length !== 0) return invalid();
        actions.endDrag();
        break;
      case PET_IPC.walkTo: {
        const [target, speed] = args;
        if (
          args.length < 1 ||
          args.length > 2 ||
          !(
            target === 'left' ||
            target === 'center' ||
            target === 'right' ||
            (typeof target === 'number' && Number.isFinite(target) && target >= 0 && target <= 1)
          ) ||
          (args.length === 2 &&
            !(typeof speed === 'number' && speed >= 1 && speed <= PET_WALK_MAX_SPEED))
        )
          return invalid();
        actions.walkTo(target, typeof speed === 'number' ? speed : undefined);
        break;
      }
      case PET_IPC.stopWalk:
        if (args.length !== 0) return invalid();
        actions.stopWalk();
        break;
      case PET_IPC.preview:
        if (args.length !== 1 || !isPetState(args[0])) return invalid();
        actions.setState(args[0]);
        break;
      case PET_IPC.quit:
        if (args.length !== 0) return invalid();
        actions.quit();
        return { ok: true, value: null };
      default:
        return invalid();
    }
    return { ok: true, value: actions.getSnapshot() };
  } catch {
    // Never expose host exception messages, paths or payloads to the page.
    return { ok: false, error: 'unavailable' };
  }
}
