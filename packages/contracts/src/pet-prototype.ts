import type { AvatarFacing } from './avatar-pack.js';

/** Internal desktop window contract. */
export const PET_IPC = {
  snapshot: 'pet:prototype:snapshot',
  interaction: 'pet:prototype:interaction',
  dragStart: 'pet:prototype:drag-start',
  dragEnd: 'pet:prototype:drag-end',
  walkTo: 'pet:prototype:walk-to',
  stopWalk: 'pet:prototype:stop-walk',
  preview: 'pet:prototype:preview',
  quit: 'pet:prototype:quit',
  changed: 'pet:prototype:changed',
  cursor: 'pet:prototype:cursor',
  gaze: 'pet:prototype:gaze',
} as const;

export const PET_STATES = ['idle', 'listening', 'thinking', 'replying', 'error'] as const;
export type PetState = (typeof PET_STATES)[number];

export function isPetState(value: unknown): value is PetState {
  return typeof value === 'string' && PET_STATES.some((state) => state === value);
}

/** All window geometry is in Electron DIP, never device pixels. */
export interface PetBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PetSnapshot {
  state: PetState;
  bounds: PetBounds;
  displayId: number;
  displayCount: number;
  scaleFactor: number;
  clickThrough: boolean;
  dragging: boolean;
  velocityX: number;
  /** Vertical speed in DIP/s, positive downward. */
  velocityY: number;
  locomotion: 'still' | 'walking' | 'falling';
  facing: AvatarFacing;
}

export type PetWalkTarget = 'left' | 'center' | 'right' | number;
/** Window-local DIP, or null once the cursor leaves the window. */
export type PetCursorPoint = { readonly x: number; readonly y: number } | null;

/** Full-screen direction in [-1, 1], positive right and up. */
export interface PetGazeVector {
  readonly x: number;
  readonly y: number;
}

export const PET_WALK_MAX_SPEED = 1000;

export type PetReply<T> =
  | { ok: true; value: T }
  | { ok: false; error: 'invalid-request' | 'untrusted-sender' | 'unavailable' };

/** No arbitrary channel, path, process, credentials or window coordinates. */
export interface PetPrototypeBridge {
  readonly version: 1;
  getSnapshot(): Promise<PetReply<PetSnapshot>>;
  setInteraction(interactive: boolean): Promise<PetReply<PetSnapshot>>;
  beginDrag(): Promise<PetReply<PetSnapshot>>;
  endDrag(): Promise<PetReply<PetSnapshot>>;
  walkTo(target: PetWalkTarget, speedPxPerSec?: number): Promise<PetReply<PetSnapshot>>;
  stopWalk(): Promise<PetReply<PetSnapshot>>;
  previewState(state: PetState): Promise<PetReply<PetSnapshot>>;
  quit(): Promise<PetReply<null>>;
  onSnapshot(listener: (snapshot: PetSnapshot) => void): () => void;
  onCursor?(listener: (point: PetCursorPoint) => void): () => void;
  onGaze?(listener: (gaze: PetGazeVector | null) => void): () => void;
}
