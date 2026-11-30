import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { deserializeBinary } from '@openbone/core';
import { Skeleton, StateMachineInstance } from '@openbone/runtime';
import { describe, expect, it } from 'vitest';

import {
  CENTER_GAZE,
  resolvePuppetFace,
  resolvePuppetInputs,
  stepPuppetGaze,
  type PuppetPulses,
} from './puppet-avatar-controller.js';

type Frame = Parameters<typeof resolvePuppetInputs>[0];

const emptyPulses = (): PuppetPulses => ({ landingToken: null, actionStartedAtMs: null });
const frame = (overrides: Partial<Frame> = {}): Frame => ({
  state: 'idle',
  expression: 'neutral',
  dragging: false,
  reducedMotion: false,
  locomotion: 'still',
  facing: 'left',
  action: null,
  landingToken: null,
  currentBody: 'idle',
  nowMs: 1000,
  ...overrides,
});
const action = (id: string, startedAtMs = 900) => ({ id, spec: { durationMs: 600 }, startedAtMs });
const inputs = (overrides: Partial<Frame>) => resolvePuppetInputs(frame(overrides), emptyPulses());

function openRig() {
  const rigPath = fileURLToPath(
    new URL('../../../assets/avatars/dafeiyu/rig.obonb', import.meta.url),
  );
  const doc = deserializeBinary(new Uint8Array(readFileSync(rigPath)));
  const smData = doc.stateMachines.find((item) => item.name === 'pet');
  expect(smData).toBeDefined();
  const skeleton = new Skeleton(doc);
  const machine = new StateMachineInstance(skeleton, smData!, { scriptHost: null });
  return { skeleton, machine };
}

function frontFaceSlotNames(skeleton: Skeleton): string[] {
  return skeleton.slots
    .map((item) => item.data.name)
    .filter(
      (name) =>
        name === 'slot_f_mouth' ||
        name === 'slot_cheek_blush' ||
        name === 'slot_fx_sweat' ||
        name.startsWith('slot_expr_eye_') ||
        name.startsWith('slot_eye_fx_') ||
        name.startsWith('slot_f_eyewhite') ||
        name.startsWith('slot_f_irid') ||
        name.startsWith('slot_f_eyelash'),
    );
}

/** 60Hz 真骨骼会话：每帧最多推进两个动作脉冲，模拟渲染循环。 */
function openRigSession() {
  const { skeleton, machine } = openRig();
  let currentBody: string | null = 'idle';
  machine.on('stateChange', ({ layer, to }) => {
    if (layer === 'body') currentBody = to;
  });
  const delivered = emptyPulses();
  const step = (overrides: Partial<Frame>) => {
    const input = frame({ ...overrides, currentBody, nowMs: 1000 });
    const { bodyState, ...face } = resolvePuppetInputs(input, delivered);
    machine.setString('state', bodyState);
    machine.setString('expression', face.expression);
    machine.setBool('blinkOn', face.blinkOn);
    machine.advance(1 / 60);
  };
  return {
    skeleton,
    machine,
    delivered,
    body: () => currentBody,
    slot: (name: string) => skeleton.slots.find((item) => item.data.name === name)!,
    bone: (name: string) => skeleton.bones.find((item) => item.data.name === name)!,
    step,
  };
}

describe('PuppetAvatar controller', () => {
  it.each([
    ['neutral', true, true],
    ['happy', false, true],
    ['blush', true, true],
    ['surprised', true, true],
    ['thinking', true, false],
    ['sad', true, true],
    ['sleepy', false, false],
    ['dizzy', false, false],
    ['wink', false, true],
    ['pat', false, true],
  ] as const)('maps %s without changing the idle body', (expression, blinkOn, allowGaze) => {
    expect(inputs({ expression })).toEqual({ bodyState: 'idle', expression, blinkOn, allowGaze });
  });

  it.each([
    ['listening', 'listening', false],
    ['thinking', 'thinking', false],
    ['replying', 'talk', true],
    ['error', 'error', true],
  ] as const)('maps the %s conversation state', (state, expression, allowGaze) => {
    expect(inputs({ state, currentBody: state })).toEqual({
      bodyState: state,
      expression,
      blinkOn: true,
      allowGaze,
    });
  });

  it('keeps pointer gaze out of listening while a user-picked expression still tracks', () => {
    const target = { x: 1, y: 1 };
    const listening = inputs({ state: 'listening', currentBody: 'listening' });
    expect(listening.allowGaze).toBe(false);
    expect(inputs({}).allowGaze).toBe(true);

    const settledGaze = (allowGaze: boolean) => {
      let gaze = CENTER_GAZE;
      for (let i = 0; i < 30; i++) gaze = stepPuppetGaze(gaze, allowGaze ? target : null, 1 / 60);
      return gaze;
    };
    // The pointer target itself is extreme; only the gate decides whether it reaches the iris.
    expect(settledGaze(true).x).toBeGreaterThan(0.9);
    expect(settledGaze(listening.allowGaze)).toEqual(CENTER_GAZE);
    // Choosing another expression during listening brings tracking back on purpose.
    expect(
      inputs({ state: 'listening', currentBody: 'listening', expression: 'blush' }).allowGaze,
    ).toBe(true);
  });

  it('lets dizzy override grab while held, then hands off to fall and land on release', () => {
    expect(inputs({ dragging: true })).toEqual({
      bodyState: 'grab',
      expression: 'grab',
      blinkOn: false,
      allowGaze: false,
    });
    expect(inputs({ dragging: true, expression: 'dizzy', locomotion: 'falling' })).toEqual({
      bodyState: 'grab',
      expression: 'dizzy',
      blinkOn: false,
      allowGaze: false,
    });
    // Released while still dizzy: fall takes over with open 'o' mouth, then land takes over on impact.
    expect(inputs({ dragging: false, expression: 'dizzy', locomotion: 'falling' })).toEqual({
      bodyState: 'fall',
      expression: 'fall',
      blinkOn: true,
      allowGaze: false,
    });
    expect(inputs({ dragging: false, expression: 'dizzy', currentBody: 'land' })).toEqual({
      bodyState: 'idle',
      expression: 'land',
      blinkOn: true,
      allowGaze: false,
    });
    expect(inputs({ dragging: false, expression: 'dizzy', currentBody: 'idle' })).toEqual({
      bodyState: 'idle',
      expression: 'dizzy',
      blinkOn: false,
      allowGaze: false,
    });
  });

  it.each([
    'walk_l',
    'walk_r',
    'turn_f2sl_side',
    'turn_f2sr_side',
    'turn_sl2f',
    'turn_sr2f',
    'turn_sl2sr',
    'turn_sr2sl',
    'act_spin_side',
  ])('keeps side-eye blink enabled and disables gaze in %s', (currentBody) => {
    expect(
      inputs({ locomotion: 'walking', facing: 'right', currentBody, expression: 'wink' }),
    ).toEqual({
      bodyState: 'walk_r',
      expression: 'wink',
      blinkOn: true,
      allowGaze: false,
    });
  });

  it.each(['turn_f2sl', 'turn_f2sr', 'turn_sl2f_front', 'turn_sr2f_front'])(
    'keeps front expression without gaze in %s',
    (currentBody) => {
      expect(inputs({ currentBody, expression: 'wink' })).toEqual({
        bodyState: 'idle',
        expression: 'wink',
        blinkOn: false,
        allowGaze: false,
      });
    },
  );

  it('requests the left turn from the front and an idle turn on stopping mid-conversation', () => {
    expect(inputs({ locomotion: 'walking', facing: 'left', expression: 'blush' })).toEqual({
      bodyState: 'walk_l',
      expression: 'blush',
      blinkOn: true,
      allowGaze: false,
    });
    expect(inputs({ state: 'replying', currentBody: 'walk_l' }).bodyState).toBe('idle');
    expect(inputs({ state: 'replying' }).bodyState).toBe('replying');
  });

  it('uses each landing edge once and keeps the landing mouth until the body completes', () => {
    const delivered = emptyPulses();
    const landed = { landingToken: 1, action: action('land'), state: 'replying' } as const;
    expect(resolvePuppetInputs(frame(landed), delivered).bodyState).toBe('land');
    expect(resolvePuppetInputs(frame({ ...landed, currentBody: 'land' }), delivered)).toEqual({
      bodyState: 'replying',
      expression: 'land',
      blinkOn: true,
      allowGaze: false,
    });
    expect(resolvePuppetInputs(frame(landed), delivered)).toEqual({
      bodyState: 'replying',
      expression: 'talk',
      blinkOn: true,
      allowGaze: true,
    });
    expect(resolvePuppetInputs(frame({ ...landed, landingToken: 2 }), delivered).bodyState).toBe(
      'land',
    );
  });

  it.each(['wave', 'nod', 'shake', 'jump', 'bounce', 'spin', 'pat', 'land'])(
    'delivers %s only once for each action start time',
    (id) => {
      const delivered = emptyPulses();
      const body = id === 'land' ? 'land' : `act_${id}`;
      const sample = { state: 'listening', action: action(id) } as const;
      expect(resolvePuppetInputs(frame(sample), delivered).bodyState).toBe(body);
      expect(
        resolvePuppetInputs(frame({ ...sample, currentBody: body }), delivered).bodyState,
      ).toBe('listening');
      expect(resolvePuppetInputs(frame(sample), delivered).bodyState).toBe('listening');
      expect(
        resolvePuppetInputs(frame({ ...sample, action: action(id, 1000) }), delivered).bodyState,
      ).toBe(body);
    },
  );

  it('plays pat, wave, spin and land to the end before a conversation state resumes', () => {
    const oneShots = [
      ['pat', ['act_pat']],
      ['wave', ['act_wave']],
      ['spin', ['act_spin', 'act_spin_side', 'act_spin_front']],
      ['land', ['land']],
    ] as const;

    for (const state of ['idle', 'listening', 'thinking'] as const) {
      for (const [id, phases] of oneShots) {
        const label = `${id} in ${state}`;
        const { machine } = openRig();
        let currentBody: string | null = 'idle';
        machine.on('stateChange', ({ layer, to }) => {
          if (layer === 'body') currentBody = to;
        });
        const delivered = emptyPulses();
        const step = (next: Frame['action']) => {
          const input = frame({ state, currentBody, action: next, nowMs: 1000 });
          const { bodyState, expression, blinkOn } = resolvePuppetInputs(input, delivered);
          machine.setString('state', bodyState);
          machine.setString('expression', expression);
          machine.setBool('blinkOn', blinkOn);
          machine.advance(1 / 60);
        };

        for (let i = 0; i < 20; i++) step(null);
        expect(currentBody, label).toBe(state);

        let played = 0;
        let resumed = false;
        const order: string[] = [];
        for (let i = 0; i < 150; i++) {
          step(action(id));
          if ((phases as readonly string[]).includes(currentBody ?? '')) played++;
          if (order[order.length - 1] !== currentBody) order.push(currentBody ?? '');
          if (played > 0 && currentBody === state) {
            resumed = true;
            break;
          }
        }

        expect(played, label).toBeGreaterThanOrEqual(30);
        expect(resumed, label).toBe(true);
        for (const phase of phases) expect(order, label).toContain(phase);
        machine.dispose();
      }
    }
  });

  it('still lets another action, grab and walking interrupt a one-shot', () => {
    const { machine } = openRig();
    let currentBody: string | null = 'idle';
    machine.on('stateChange', ({ layer, to }) => {
      if (layer === 'body') currentBody = to;
    });
    const delivered = emptyPulses();
    const step = (
      next: Frame['action'],
      dragging = false,
      locomotion: Frame['locomotion'] = 'still',
    ) => {
      const input = frame({
        state: 'listening',
        currentBody,
        action: next,
        dragging,
        locomotion,
        nowMs: 1000,
      });
      const { bodyState, expression, blinkOn } = resolvePuppetInputs(input, delivered);
      machine.setString('state', bodyState);
      machine.setString('expression', expression);
      machine.setBool('blinkOn', blinkOn);
      machine.advance(1 / 60);
    };

    for (let i = 0; i < 20; i++) step(null);
    expect(currentBody).toBe('listening');
    for (let i = 0; i < 6; i++) step(action('pat'));
    expect(currentBody).toBe('act_pat');

    step(action('wave', 950));
    expect(currentBody).toBe('act_wave');
    step(action('wave', 950), true);
    expect(currentBody).toBe('grab');

    for (let i = 0; i < 30; i++) step(null, false, 'walking');
    expect(currentBody).toBe('walk_l');
    machine.dispose();
  });

  it.each([
    ['left', 'walk_l'],
    ['right', 'walk_r'],
  ] as const)(
    'starts walking within one frame from every side-on spin frame (%s)',
    (facing, walk) => {
      // `act_spin_side` is 0.40s: 24 advances land on its last visible 1/60 frame, and the 25th
      // request is evaluated exactly on the zero-cut exit frame that used to win unconditionally.
      for (let spinFrame = 1; spinFrame <= 25; spinFrame++) {
        const rig = openRigSession();
        let guard = 0;
        while (rig.body() !== 'act_spin_side' && guard++ < 60) rig.step({ action: action('spin') });
        expect(rig.body(), `frame ${spinFrame}`).toBe('act_spin_side');
        for (let frame = 1; frame < spinFrame; frame++) rig.step({});
        expect(rig.body(), `frame ${spinFrame}`).toBe('act_spin_side');

        rig.step({ locomotion: 'walking', facing });
        expect(rig.body(), `frame ${spinFrame}`).toBe(walk);

        // Side -> side: the front body and every front facial slot must stay hidden, and the
        // second frame proves no delayed front re-alignment was queued by the exit cut.
        const frontFace = frontFaceSlotNames(rig.skeleton);
        for (let frame = 0; frame < 2; frame++) {
          expect(rig.slot('slot_f_face').attachmentName, `frame ${spinFrame}`).toBeNull();
          expect(Math.abs(rig.bone('view_front').scaleX), `frame ${spinFrame}`).toBeLessThan(1e-4);
          for (const name of frontFace) {
            expect(rig.slot(name).attachmentName, `${name} @ ${spinFrame}`).toBeNull();
          }
          if (frame === 0) rig.step({ locomotion: 'walking', facing });
        }
        expect(rig.slot('slot_s_face').attachmentName, `frame ${spinFrame}`).not.toBeNull();
        rig.machine.dispose();
      }
    },
  );

  it('keeps a nod pulse pending through the side spin, then plays it in full on the front', () => {
    const rig = openRigSession();
    let guard = 0;
    while (rig.body() !== 'act_spin_side' && guard++ < 60) rig.step({ action: action('spin') });
    expect(rig.body()).toBe('act_spin_side');

    // Side-on the controller must not consume the pulse; the body stays in the spin.
    rig.step({ action: action('nod', 950) });
    expect(rig.delivered.actionStartedAtMs).toBe(900);
    expect(rig.body()).toBe('act_spin_side');

    let enteredAt = 0;
    let nodFrames = 0;
    for (let frame = 1; frame <= 60; frame++) {
      rig.step({ action: action('nod', 950) });
      if (rig.body() === 'act_nod') {
        if (enteredAt === 0) enteredAt = frame;
        nodFrames++;
      } else if (enteredAt > 0) break;
    }
    expect(enteredAt).toBeGreaterThan(0);
    expect(nodFrames).toBeGreaterThanOrEqual(30);
    expect(rig.delivered.actionStartedAtMs).toBe(950);
    rig.machine.dispose();
  });

  it.each([
    ['left', 'turn_f2sl'],
    ['right', 'turn_f2sr'],
  ] as const)(
    'turns into %s walking on the next frame while the 360 spin is front-on',
    (facing, turn) => {
      const rig = openRigSession();
      let guard = 0;
      while (rig.body() !== 'act_spin_front' && guard++ < 80) rig.step({ action: action('spin') });
      expect(rig.body()).toBe('act_spin_front');

      let enteredAt = 0;
      for (let frame = 1; frame <= 2; frame++) {
        rig.step({ locomotion: 'walking', facing });
        if (enteredAt === 0 && rig.body() === turn) enteredAt = frame;
      }
      expect(enteredAt).toBeLessThanOrEqual(2);
      expect(rig.body()).toBe(turn);
      rig.machine.dispose();
    },
  );

  it('plays a nod on the next frame instead of swallowing it while the 360 spin is front-on', () => {
    const rig = openRigSession();
    let guard = 0;
    while (rig.body() !== 'act_spin_front' && guard++ < 80) rig.step({ action: action('spin') });
    expect(rig.body()).toBe('act_spin_front');

    let enteredAt = 0;
    let nodFrames = 0;
    for (let frame = 1; frame <= 60; frame++) {
      rig.step({ action: action('nod', 950) });
      if (rig.body() === 'act_nod') {
        if (enteredAt === 0) enteredAt = frame;
        nodFrames++;
      } else if (enteredAt > 0) break;
    }
    expect(enteredAt).toBeGreaterThan(0);
    expect(enteredAt).toBeLessThanOrEqual(2);
    expect(nodFrames).toBeGreaterThanOrEqual(30);
    rig.machine.dispose();
  });

  it('waits for the front before delivering an action and ignores expired actions', () => {
    const delivered = emptyPulses();
    expect(
      resolvePuppetInputs(frame({ currentBody: 'turn_sl2f', action: action('pat') }), delivered)
        .bodyState,
    ).toBe('idle');
    expect(resolvePuppetInputs(frame({ action: action('pat') }), delivered).bodyState).toBe(
      'act_pat',
    );
    expect(resolvePuppetInputs(frame({ action: action('wave', 100) }), delivered).bodyState).toBe(
      'idle',
    );
  });

  it('reduces motion to neutral idle without tracking', () => {
    expect(
      inputs({
        reducedMotion: true,
        state: 'replying',
        expression: 'dizzy',
        dragging: true,
        action: action('wave'),
      }),
    ).toEqual({
      bodyState: 'idle',
      expression: 'neutral',
      blinkOn: true,
      allowGaze: false,
    });
    expect(inputs({ currentBody: 'act_wave' }).allowGaze).toBe(false);
  });

  it('interpolates to a bounded gaze target and smooths back to center', () => {
    const halfLife = Math.log(2) / 8;
    const tracked = stepPuppetGaze(CENTER_GAZE, { x: 3, y: -1 }, halfLife);
    expect(tracked).toEqual({ x: 0.5, y: -0.5 });
    expect(stepPuppetGaze(tracked, null, halfLife)).toEqual({ x: 0.25, y: -0.25 });
  });

  it('never overlaps front facial slots onto side views across built-in dafeiyu turns and spin', () => {
    const { skeleton, machine } = openRig();
    const bone = (name: string) => skeleton.bones.find((item) => item.data.name === name)!;
    const slot = (name: string) => skeleton.slots.find((item) => item.data.name === name)!;
    const frontFaceSlots = frontFaceSlotNames(skeleton);

    const delivered = emptyPulses();
    let currentBody: string | null = 'idle';
    machine.on('stateChange', ({ layer, to }) => {
      if (layer === 'body') currentBody = to;
    });

    const stepSequence = (overrides: Partial<Frame>, steps: number, checkMouth: boolean) => {
      for (let i = 0; i < steps; i++) {
        const input = frame({ ...overrides, currentBody, expression: 'happy' });
        const { bodyState, ...face } = resolvePuppetInputs(input, delivered);
        const applied = resolvePuppetFace(input, currentBody, bodyState);
        machine.setString('state', bodyState);
        machine.setString('expression', applied.expression);
        machine.setBool('blinkOn', applied.blinkOn);
        machine.advance(1 / 60);

        const frontVisible = slot('slot_f_face').attachmentName !== null;
        const sideVisible = slot('slot_s_face').attachmentName !== null;
        expect(frontVisible && sideVisible).toBe(false);
        if (sideVisible) {
          for (const name of frontFaceSlots) {
            expect(slot(name).attachmentName).toBeNull();
          }
          expect(Math.abs(bone('view_front').scaleX)).toBeLessThan(1e-4);
        }
        if (frontVisible) {
          expect(Math.abs(bone('view_side').scaleX)).toBeLessThan(1e-4);
          if (checkMouth) {
            expect(slot('slot_f_mouth').attachmentName).toBe('mouth_happy');
          }
        }
        void face;
      }
    };

    // Settle happy expression first (0.06s expression crossfade)
    stepSequence({}, 6, false);
    // Front -> Side Left -> Side Right -> Front -> Side Right -> Front -> 360 Spin -> Walk -> Urgent Grab
    stepSequence({ locomotion: 'walking', facing: 'left' }, 30, true);
    expect(currentBody).toBe('walk_l');
    stepSequence({ locomotion: 'walking', facing: 'right' }, 30, true);
    expect(currentBody).toBe('walk_r');
    stepSequence({ locomotion: 'still' }, 30, true);
    expect(currentBody).toBe('idle');
    stepSequence({ locomotion: 'walking', facing: 'right' }, 30, true);
    expect(currentBody).toBe('walk_r');
    stepSequence({ locomotion: 'still' }, 30, true);
    expect(currentBody).toBe('idle');
    stepSequence({ action: action('spin', 900) }, 48, true);
    expect(currentBody).toBe('idle');
    stepSequence({ locomotion: 'walking', facing: 'left' }, 24, true);
    stepSequence({ dragging: true }, 12, false);
    expect(currentBody).toBe('grab');
    machine.dispose();
  });

  it('keeps open mouth without wavy or smile flashes across dizzy -> fall -> land -> idle', () => {
    const { skeleton, machine } = openRig();
    const slot = (name: string) => skeleton.slots.find((item) => item.data.name === name)!;
    const delivered = emptyPulses();
    let currentBody: string | null = 'idle';
    machine.on('stateChange', ({ layer, to }) => {
      if (layer === 'body') currentBody = to;
    });

    const step = (overrides: Partial<Frame>) => {
      const input = frame({ ...overrides, currentBody, expression: 'dizzy' });
      const { bodyState, ...face } = resolvePuppetInputs(input, delivered);
      machine.setString('state', bodyState);
      machine.setString('expression', face.expression);
      machine.setBool('blinkOn', face.blinkOn);
      machine.advance(1 / 60);
      return slot('slot_f_mouth').attachmentName;
    };

    // Held while dizzy: wavy mouth on grab body.
    for (let i = 0; i < 6; i++) step({ dragging: true });
    expect(currentBody).toBe('grab');
    expect(slot('slot_f_mouth').attachmentName).toBe('mouth_wavy');

    // Release while still dizzy: EVERY frame of fall (including frame 0!) must show mouth_o.
    for (let i = 0; i < 12; i++) {
      expect(step({ dragging: false, locomotion: 'falling' })).toBe('mouth_o');
      expect(currentBody).toBe('fall');
    }

    // Impact onto taskbar while still dizzy: EVERY frame of 560ms land must show mouth_o (zero flashes).
    let landFrames = 0;
    for (let i = 0; i < 50; i++) {
      const mouth = step({ dragging: false, locomotion: 'still', landingToken: 1 });
      if (currentBody === 'land') {
        landFrames++;
        expect(mouth).toBe('mouth_o');
      } else if (landFrames > 0) {
        break;
      }
    }
    expect(landFrames).toBeGreaterThanOrEqual(30);
    expect(currentBody).toBe('idle');

    // Back to idle while dizzy still active: smoothly restores dizzy wavy mouth.
    for (let i = 0; i < 6; i++) step({ dragging: false, locomotion: 'still', landingToken: 1 });
    expect(slot('slot_f_mouth').attachmentName).toBe('mouth_wavy');

    // Re-grabbing mid-land while dizzy must immediately enter grab + mouth_wavy on frame 0.
    for (let i = 0; i < 5; i++) {
      expect(step({ dragging: false, locomotion: 'still', landingToken: 2 })).toBe('mouth_o');
      expect(currentBody).toBe('land');
    }
    expect(step({ dragging: true, locomotion: 'still', landingToken: 2 })).toBe('mouth_wavy');
    expect(currentBody).toBe('grab');
    machine.dispose();
  });

  it('cups the left ear and keeps the eyes moving through the listening loop', () => {
    const { skeleton, machine } = openRig();
    const slot = (name: string) => skeleton.slots.find((item) => item.data.name === name)!;
    const bone = (name: string) => skeleton.bones.find((item) => item.data.name === name)!;
    const delivered = emptyPulses();
    let currentBody: string | null = 'idle';
    machine.on('stateChange', ({ layer, to }) => {
      if (layer === 'body') currentBody = to;
    });

    const irisX: number[] = [];
    for (let i = 0; i < 144; i++) {
      const input = frame({ state: 'listening', currentBody });
      const { bodyState, expression, blinkOn } = resolvePuppetInputs(input, delivered);
      machine.setString('state', bodyState);
      machine.setString('expression', expression);
      machine.setBool('blinkOn', blinkOn);
      machine.advance(1 / 60);
      irisX.push(bone('iris_l').x);
    }

    expect(currentBody).toBe('listening');
    // The resting left hand is replaced by the ear-cup pair, never shown together with it.
    expect(slot('slot_f_handwear-l').attachmentName).toBeNull();
    expect(slot('slot_pose_arm_back').attachmentName).toBe('hand_listen_back');
    expect(slot('slot_pose_hand').attachmentName).toBe('hand_listen_front');
    // 2.4s at 60Hz: the pupils must actually travel, not sit at one fixed offset. Each eye may only
    // move a few pixels before leaving its own eye white, so the safe wander is smaller than before.
    expect(Math.max(...irisX) - Math.min(...irisX)).toBeGreaterThan(1.5);
    machine.dispose();
  });

  it('lifts the listening pupils straight up before any sideways wander starts', () => {
    const { skeleton, machine } = openRig();
    const bone = (name: string) => skeleton.bones.find((item) => item.data.name === name)!;
    const delivered = emptyPulses();
    let currentBody: string | null = 'idle';
    machine.on('stateChange', ({ layer, to }) => {
      if (layer === 'body') currentBody = to;
    });

    const step = (state: 'idle' | 'listening') => {
      const input = frame({ state, currentBody });
      const { bodyState, expression, blinkOn } = resolvePuppetInputs(input, delivered);
      machine.setString('state', bodyState);
      machine.setString('expression', expression);
      machine.setBool('blinkOn', blinkOn);
      machine.advance(1 / 60);
    };

    for (let i = 0; i < 6; i++) step('idle');
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < 4; i++) {
      step('listening');
      xs.push(bone('iris_l').x, bone('iris_r').x);
      ys.push(bone('iris_l').y);
    }

    // Both pupils rest flush on their eye-white lower arc, so the 60ms entry must lift them
    // straight up: the first 80ms of keyed sideways offset is zero, which keeps them centred
    // while the blend is still fading in.
    expect(xs.every((x) => Math.abs(x) < 1e-6)).toBe(true);
    expect(ys[0]).toBeGreaterThan(0);
    for (let i = 1; i < ys.length; i++) expect(ys[i]!).toBeGreaterThan(ys[i - 1]!);
    machine.dispose();
  });

  it('looks up with an open mouth and both hands resting while thinking', () => {
    const { skeleton, machine } = openRig();
    const slot = (name: string) => skeleton.slots.find((item) => item.data.name === name)!;
    const bone = (name: string) => skeleton.bones.find((item) => item.data.name === name)!;
    const delivered = emptyPulses();
    let currentBody: string | null = 'idle';
    machine.on('stateChange', ({ layer, to }) => {
      if (layer === 'body') currentBody = to;
    });

    const step = (state: 'idle' | 'thinking') => {
      const input = frame({ state, currentBody });
      const { bodyState, expression, blinkOn } = resolvePuppetInputs(input, delivered);
      machine.setString('state', bodyState);
      machine.setString('expression', expression);
      machine.setBool('blinkOn', blinkOn);
      machine.advance(1 / 60);
    };

    for (let i = 0; i < 10; i++) step('idle');
    const idleIrisY = bone('iris_l').y;
    for (let i = 0; i < 10; i++) step('thinking');

    expect(currentBody).toBe('thinking');
    // Thinking keeps the ordinary resting hands: no raised arm, no ear-cup leftovers.
    expect(slot('slot_f_handwear-l').attachmentName).toBe('f_handwear-l');
    expect(slot('slot_pose_arm_back').attachmentName).toBeNull();
    expect(slot('slot_pose_hand').attachmentName).toBeNull();
    expect(slot('slot_f_mouth').attachmentName).toBe('mouth_o');
    expect(bone('iris_l').y).toBeGreaterThan(idleIrisY + 3);
    machine.dispose();
  });

  it('keeps one left hand and clears pose slots on side views across conversation transitions', () => {
    const { skeleton, machine } = openRig();
    const slot = (name: string) => skeleton.slots.find((item) => item.data.name === name)!;
    const delivered = emptyPulses();
    let currentBody: string | null = 'idle';
    machine.on('stateChange', ({ layer, to }) => {
      if (layer === 'body') currentBody = to;
    });

    const run = (overrides: Partial<Frame>, frames: number) => {
      for (let i = 0; i < frames; i++) {
        const input = frame({ ...overrides, currentBody });
        const { bodyState, expression, blinkOn } = resolvePuppetInputs(input, delivered);
        machine.setString('state', bodyState);
        machine.setString('expression', expression);
        machine.setBool('blinkOn', blinkOn);
        machine.advance(1 / 60);

        // `listening` hides the resting hand and raises the ear-cup one: both must never coexist.
        const restingHand = slot('slot_f_handwear-l').attachmentName;
        const poseHand = slot('slot_pose_hand').attachmentName;
        expect(restingHand !== null && poseHand !== null).toBe(false);
        if (slot('slot_s_face').attachmentName !== null) {
          expect(slot('slot_pose_arm_back').attachmentName).toBeNull();
          expect(slot('slot_pose_hand').attachmentName).toBeNull();
        }
      }
    };

    run({}, 12); // idle
    run({ state: 'listening' }, 48);
    run({ state: 'thinking' }, 48);
    run({}, 48);
    run({ locomotion: 'walking', facing: 'left' }, 60);
    expect(currentBody).toBe('walk_l');
    run({ state: 'listening', locomotion: 'still' }, 90);
    expect(currentBody).toBe('listening');
    run({ dragging: true }, 30);
    expect(currentBody).toBe('grab');
    machine.dispose();
  });
});
