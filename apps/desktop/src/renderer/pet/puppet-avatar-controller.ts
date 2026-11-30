import { PET_STATES, type PetGazeVector, type PetSnapshot, type PetState } from '@pet/contracts';

import { actionActive, type ActiveAction } from './avatar-physics.js';
import type { PetExpression } from './expression.js';

const actionStates = {
  land: 'land',
  wave: 'act_wave',
  nod: 'act_nod',
  shake: 'act_shake',
  jump: 'act_jump',
  bounce: 'act_bounce',
  spin: 'act_spin',
  pat: 'act_pat',
} as const;

type PuppetActionState = (typeof actionStates)[keyof typeof actionStates];
type PuppetBodyState = PetState | PuppetActionState | 'grab' | 'fall' | 'walk_l' | 'walk_r';
type PuppetExpression = PetExpression | 'listening' | 'grab' | 'fall' | 'land' | 'error' | 'talk';

const oneShots: ReadonlySet<string> = new Set([
  ...Object.values(actionStates),
  'act_spin_side',
  'act_spin_front',
]);
const sideViews = new Set([
  'walk_l',
  'walk_r',
  'turn_f2sl_side',
  'turn_f2sr_side',
  'turn_sl2f',
  'turn_sr2f',
  'turn_sl2sr',
  'turn_sr2sl',
  'act_spin_side',
]);
const frontRest: ReadonlySet<string> = new Set(PET_STATES);
const closedEyes: ReadonlySet<PuppetExpression> = new Set([
  'happy',
  'pat',
  'grab',
  'dizzy',
  'sleepy',
  'wink',
]);
const stateExpressions = {
  idle: 'neutral',
  listening: 'listening',
  thinking: 'thinking',
  replying: 'talk',
  error: 'error',
} as const;

export function puppetActionState(id: string): PuppetActionState | undefined {
  return Object.hasOwn(actionStates, id)
    ? actionStates[id as keyof typeof actionStates]
    : undefined;
}

export function isPuppetOneShot(body: string): boolean {
  return oneShots.has(body);
}

interface PuppetFrame {
  state: PetState;
  expression: PetExpression;
  dragging: boolean;
  reducedMotion: boolean;
  locomotion: PetSnapshot['locomotion'];
  facing: PetSnapshot['facing'];
  action: ActiveAction | null;
  landingToken: number | null;
  currentBody: string | null;
  nowMs: number;
}

export interface PuppetPulses {
  landingToken: number | null;
  actionStartedAtMs: number | null;
}

function faceFor(
  frame: PuppetFrame,
  body: string | null,
  requestedBody: PuppetBodyState,
): PuppetExpression {
  if (frame.reducedMotion) return 'neutral';
  if (frame.dragging) return frame.expression === 'dizzy' ? 'dizzy' : 'grab';
  if (frame.locomotion === 'falling') return 'fall';
  if (body === 'land' || requestedBody === 'land') return 'land';
  return frame.expression === 'neutral' ? stateExpressions[frame.state] : frame.expression;
}

export function resolvePuppetFace(
  frame: PuppetFrame,
  body: string | null,
  requestedBody: PuppetBodyState,
) {
  const expression = faceFor(frame, body, requestedBody);
  const side = body !== null && sideViews.has(body);
  return {
    expression,
    blinkOn: side || !closedEyes.has(expression),
    // `listening` already animates its own eye wander; adding the pointer gaze on top pushed
    // the iris out of the eye white in the upper-right corner.
    allowGaze:
      !frame.reducedMotion &&
      frame.locomotion === 'still' &&
      frontRest.has(body ?? frame.state) &&
      frontRest.has(requestedBody) &&
      expression !== 'dizzy' &&
      expression !== 'grab' &&
      expression !== 'listening' &&
      expression !== 'sleepy' &&
      expression !== 'thinking',
  };
}

function bodyFor(frame: PuppetFrame, delivered: PuppetPulses): PuppetBodyState {
  if (frame.reducedMotion) return 'idle';
  if (frame.dragging) return 'grab';
  if (frame.locomotion === 'falling') return 'fall';

  const { action, currentBody, landingToken } = frame;
  const actionState =
    action !== null &&
    action.startedAtMs !== delivered.actionStartedAtMs &&
    actionActive(action, frame.nowMs)
      ? puppetActionState(action.id)
      : undefined;
  const landed = landingToken !== null && landingToken !== delivered.landingToken;

  // A turn only accepts grab/fall until it finishes. Keep pulses pending until the front is available.
  if (currentBody !== null && (sideViews.has(currentBody) || currentBody.startsWith('turn_'))) {
    if (frame.locomotion === 'walking') return frame.facing === 'left' ? 'walk_l' : 'walk_r';
    return 'idle';
  }

  if (landed || actionState === 'land') {
    if (currentBody === 'land') return frame.state;
    delivered.landingToken = landingToken;
    if (actionState === 'land' && action !== null) delivered.actionStartedAtMs = action.startedAtMs;
    return 'land';
  }

  if (currentBody !== null && isPuppetOneShot(currentBody) && actionState === currentBody)
    return frame.state;
  if (frame.locomotion === 'walking') return frame.facing === 'left' ? 'walk_l' : 'walk_r';
  if (actionState !== undefined && action !== null) {
    delivered.actionStartedAtMs = action.startedAtMs;
    return actionState;
  }
  return frame.state;
}

export function resolvePuppetInputs(frame: PuppetFrame, delivered: PuppetPulses) {
  const bodyState = bodyFor(frame, delivered);
  return { bodyState, ...resolvePuppetFace(frame, frame.currentBody, bodyState) };
}

export const CENTER_GAZE: PetGazeVector = { x: 0, y: 0 };

export function stepPuppetGaze(
  previous: PetGazeVector,
  target: PetGazeVector | null,
  dt: number,
): PetGazeVector {
  const blend = 1 - Math.exp(-8 * dt);
  const axis = (from: number, to: number) => from + (Math.max(-1, Math.min(1, to)) - from) * blend;
  return { x: axis(previous.x, target?.x ?? 0), y: axis(previous.y, target?.y ?? 0) };
}
