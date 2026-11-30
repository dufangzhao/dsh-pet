import {
  deserialize,
  deserializeBinary,
  isBinaryDocument,
  type StateMachineData,
} from '@openbone/core';
import { WebGLRenderer } from '@openbone/render-webgl';
import { Skeleton, StateMachineInstance } from '@openbone/runtime';
import { PET_STATES, type DesktopAvatarBridge, type PetGazeVector } from '@pet/contracts';
import { useLayoutEffect, useRef, useState } from 'react';

import { readAvatarBridge } from '../shared/use-avatars.js';
import type { SpriteAvatarProps } from './SpriteAvatar.js';
import {
  DIZZY_MIN_VELOCITY,
  HOVER_POP_MS,
  REST_SWING,
  avatarFrameGap,
  hoverBounce,
  nextAvatarFrame,
  stepSwing,
  updateLanding,
  type LandingState,
} from './avatar-physics.js';
import {
  CENTER_GAZE,
  isPuppetOneShot,
  resolvePuppetFace,
  resolvePuppetInputs,
  stepPuppetGaze,
  type PuppetPulses,
} from './puppet-avatar-controller.js';
import './sprite-avatar.css';
import './puppet-avatar.css';

export interface PuppetAvatarProps extends SpriteAvatarProps {
  gazeRef?: React.RefObject<PetGazeVector | null> | undefined;
  readRig?: DesktopAvatarBridge['readRig'] | undefined;
}

async function loadTexture(src: string): Promise<HTMLImageElement> {
  // An imported rig can contain arbitrary paths. Textures must be embedded in the rig.
  if (!/^data:image\/(?:png|webp|jpeg|gif|avif);base64,/i.test(src)) {
    throw new Error('OpenBone textures must be embedded raster images');
  }
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

export function preservePuppetOneShots(machine: StateMachineData): StateMachineData {
  return {
    ...machine,
    layers: machine.layers.map((layer) => {
      if (layer.name !== 'body') return layer;
      const oneShots = new Set(
        layer.states
          .filter((state) => state.onComplete && isPuppetOneShot(state.name))
          .map((state) => state.id),
      );
      const restNames: ReadonlySet<string> = new Set(PET_STATES);
      const rest = new Set(
        layer.states.filter((state) => restNames.has(state.name)).map((state) => state.id),
      );
      // v3 includes direct transitions back to rest. Let onComplete own that return,
      // so releasing an input pulse leaves the clip time to play.
      return {
        ...layer,
        transitions: layer.transitions.filter(
          ({ from, to }) => !oneShots.has(from) || !rest.has(to),
        ),
      };
    }),
  };
}

interface LoadedRig {
  pack: PuppetAvatarProps['pack'];
  readRig: PuppetAvatarProps['readRig'];
  renderer: WebGLRenderer;
  skeleton: ConstructorParameters<typeof Skeleton>[0];
  machine: StateMachineData;
  release: () => void;
  isReleased: () => boolean;
}

export function PuppetAvatar({
  pack,
  state,
  expression,
  snapshot,
  dragging,
  reducedMotion,
  frameRate = '60',
  lockFps = false,
  hovered = false,
  action,
  onLand,
  onShake,
  gazeRef,
  readRig,
  name = null,
  register,
  interactive = true,
  ...handlers
}: PuppetAvatarProps): React.JSX.Element {
  const poseRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [rig, setRig] = useState<LoadedRig | null>(null);
  const { id, canvas: artboard, anchors, physics } = pack.manifest;
  const locomotion = snapshot?.locomotion ?? 'still';
  const velocityX = snapshot?.velocityX ?? 0;
  const velocityY = snapshot?.velocityY ?? 0;
  const frame = {
    state,
    expression,
    dragging,
    reducedMotion,
    frameRate,
    lockFps,
    hovered,
    action,
    locomotion,
    facing: snapshot?.facing ?? 'left',
    velocityX,
    gazeRef,
  };
  const latest = useRef(frame);
  const landing = useRef<LandingState>({ locomotion, dragging, peakFallSpeed: 0, rebound: null });
  const landingToken = useRef<number | null>(null);
  const landingSequence = useRef(0);
  const hoverAt = useRef(-Infinity);
  const wasHovered = useRef(false);
  const shakeSign = useRef(0);
  const delivered = useRef<PuppetPulses>({ landingToken: null, actionStartedAtMs: null });

  useLayoutEffect(() => {
    latest.current = frame;
  });

  useLayoutEffect(() => {
    const next = updateLanding(landing.current, {
      locomotion,
      dragging,
      velocityY,
      reducedMotion,
      now: performance.now(),
      amp: 0,
    });
    landing.current = next;
    if (reducedMotion || dragging || locomotion !== 'still') landingToken.current = null;
    if (next.impactSpeed !== null) {
      if (!reducedMotion) landingToken.current = ++landingSequence.current;
      onLand?.(next.impactSpeed);
    }
  }, [locomotion, dragging, velocityY, reducedMotion, onLand]);

  useLayoutEffect(() => {
    if (reducedMotion) hoverAt.current = -Infinity;
    else if (hovered && !wasHovered.current) hoverAt.current = performance.now();
    wasHovered.current = hovered;
  }, [hovered, reducedMotion]);

  useLayoutEffect(() => {
    if (!dragging || reducedMotion) {
      shakeSign.current = 0;
      return;
    }
    if (Math.abs(velocityX) < DIZZY_MIN_VELOCITY) return;
    const sign = Math.sign(velocityX);
    const previous = shakeSign.current;
    shakeSign.current = sign;
    if (previous !== 0 && previous !== sign) onShake?.(velocityX);
  }, [dragging, reducedMotion, velocityX, onShake]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const spec = pack.manifest.rig;
    if (canvas === null || spec === undefined) return;
    setRig(null);
    const textures = new Map<string, HTMLImageElement>();
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer(canvas, (textureId) => textures.get(textureId));
    } catch {
      return;
    }
    let cancelled = false;
    const release = () => {
      if (cancelled) return;
      cancelled = true;
      canvas.removeEventListener('webglcontextlost', onContextLostBeforeReady);
      textures.clear();
      // dispose also invalidates the texture cache.
      renderer.dispose();
    };
    const onContextLostBeforeReady = () => {
      canvas.hidden = true;
      release();
      setRig((current) => (current?.renderer === renderer ? null : current));
    };
    canvas.addEventListener('webglcontextlost', onContextLostBeforeReady);
    async function load(): Promise<void> {
      const result = await (readRig ? readRig(id) : readAvatarBridge()?.readRig?.(id));
      if (cancelled) return;
      if (result === undefined) {
        release();
        return;
      }
      if (!result.ok) throw new Error(result.error.code);
      const doc = isBinaryDocument(result.value)
        ? deserializeBinary(result.value)
        : deserialize(new TextDecoder().decode(result.value));
      const machine = doc.stateMachines.find((item) => item.name === spec?.stateMachine);
      if (machine === undefined) throw new Error('OpenBone state machine is missing');

      const packed = new Set(doc.atlas?.regions.map((region) => region.image));
      const assets = [
        ...(doc.atlas?.pages ?? []),
        ...doc.images.filter((image) => !packed.has(image.id)),
      ];
      const decoded = await Promise.all(
        assets.map(async ({ id, src }) => [id, await loadTexture(src)] as const),
      );
      if (cancelled) return;
      for (const [id, image] of decoded) textures.set(id, image);
      setRig({
        pack,
        readRig,
        renderer,
        skeleton: doc,
        machine: preservePuppetOneShots(machine),
        release,
        isReleased: () => cancelled,
      });
    }
    void load().catch((error: unknown) => {
      if (cancelled) return;
      release();
      console.warn('OpenBone avatar could not load', error);
    });
    return release;
  }, [id, pack, readRig]);

  useLayoutEffect(() => {
    const pose = poseRef.current;
    const canvas = canvasRef.current;
    if (
      pose === null ||
      canvas === null ||
      rig === null ||
      rig.isReleased() ||
      rig.pack !== pack ||
      rig.readRig !== readRig
    )
      return;

    const { renderer, skeleton: doc } = rig;
    let skeleton: Skeleton;
    let machine: StateMachineInstance;
    try {
      skeleton = new Skeleton(doc);
      machine = new StateMachineInstance(skeleton, rig.machine, { scriptHost: null });
    } catch (error) {
      rig.release();
      setRig((current) => (current === rig ? null : current));
      console.warn('OpenBone avatar could not initialize', error);
      return;
    }
    const inputs = new Set(rig.machine.inputs.flatMap((item) => [item.id, item.name]));
    const hasState = inputs.has('state');
    const hasExpression = inputs.has('expression');
    const hasBlink = inputs.has('blinkOn');
    const hasGazeX = inputs.has('gazeX');
    const hasGazeY = inputs.has('gazeY');

    let frameId = 0;
    let stopped = false;
    let last = performance.now();
    let dueAt = last;
    let lastGap: number | null = null;
    let swing = REST_SWING;
    let gaze = CENTER_GAZE;
    let currentBody: string | null = null;
    let onBodyChange: ((body: string) => void) | undefined;
    const off = machine.on('stateChange', ({ layer, to }) => {
      if (layer !== 'body') return;
      currentBody = to;
      onBodyChange?.(to);
    });

    let observer: ResizeObserver | null = null;
    const onContextLost = () => {
      fail();
    };
    const teardown = () => {
      if (stopped) return;
      stopped = true;
      canvas.hidden = true;
      cancelAnimationFrame(frameId);
      pose.style.transform = '';
      off();
      machine.dispose();
      observer?.disconnect();
      window.removeEventListener('resize', paint);
      canvas.removeEventListener('webglcontextlost', onContextLost);
    };
    const fail = () => {
      teardown();
      rig.release();
      setRig((current) => (current === rig ? null : current));
    };
    const paint = () => {
      if (stopped) return;
      const width = Math.round(pose.clientWidth * window.devicePixelRatio);
      const height = Math.round(pose.clientHeight * window.devicePixelRatio);
      if (width === 0 || height === 0) return;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const zoom = Math.min(width / doc.width, height / doc.height);
      try {
        renderer.render(skeleton, {
          zoom,
          x: (width - doc.width * zoom) / 2,
          y: (height - doc.height * zoom) / 2,
        });
        if (renderer.drawCalls > 0) canvas.hidden = false;
      } catch (error) {
        fail();
        console.warn('OpenBone avatar could not render', error);
      }
    };

    const step = (now: number) => {
      if (stopped) return;
      const current = latest.current;
      const hoverAge = now - hoverAt.current;
      const gap = avatarFrameGap({
        ...current,
        squash:
          currentBody === 'land' ||
          (landingToken.current !== null && landingToken.current !== delivered.current.landingToken)
            ? 1
            : 0,
        hoverPop: hoverAge < HOVER_POP_MS ? 1 : 0,
      });
      if (gap !== lastGap) {
        lastGap = gap;
        dueAt = now;
      }
      const next = gap === null ? now : nextAvatarFrame(now, dueAt, gap);
      if (next !== null) {
        dueAt = next;
        const deltaMs = Math.min(100, Math.max(0, now - last));
        last = now;
        const input = {
          ...current,
          currentBody,
          landingToken: landingToken.current,
          nowMs: Date.now(),
        };
        const { bodyState, ...face } = resolvePuppetInputs(input, delivered.current);
        const startGaze = gaze;
        const target = current.gazeRef?.current ?? null;
        const writeFace = ({ expression, blinkOn, allowGaze }: typeof face) => {
          // Entering a state that owns its own eye motion (listening, side views, reduced motion) must
          // center the pupils on this very frame; easing out the previous target left a stale 0.875
          // offset on the first listening frame and pushed the iris out of the eye white. While gaze
          // is allowed a null target (pointer left the stage) still eases smoothly back to center.
          gaze =
            !reducedMotion && allowGaze
              ? stepPuppetGaze(startGaze, target, deltaMs / 1000)
              : CENTER_GAZE;
          if (hasExpression) machine.setString('expression', expression);
          if (hasBlink) machine.setBool('blinkOn', blinkOn);
          if (hasGazeX) machine.setNumber('gazeX', gaze.x);
          if (hasGazeY) machine.setNumber('gazeY', gaze.y);
        };
        // Body state changes can update blink/gaze eligibility on the same frame.
        onBodyChange = (body) => writeFace(resolvePuppetFace(input, body, bodyState));
        try {
          if (hasState) machine.setString('state', bodyState);
          writeFace(face);
          machine.advance(reducedMotion ? 0 : deltaMs / 1000);
        } catch (error) {
          fail();
          console.warn('OpenBone avatar could not advance', error);
          return;
        }
        const pop = hoverBounce(hoverAge);
        swing = stepSwing(swing, { ...current, dtMs: deltaMs }, physics);
        const popScale = 1 - 0.055 * pop;
        pose.style.transform = reducedMotion
          ? ''
          : `translateY(${pose.clientWidth * 0.025 * pop}px) rotate(${swing.angleDeg * 0.45}deg) scale(${1 / popScale}, ${popScale})`;
        paint();
      }
      if (!reducedMotion && !stopped) frameId = requestAnimationFrame(step);
    };

    observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(paint);
    observer?.observe(pose);
    window.addEventListener('resize', paint);
    canvas.addEventListener('webglcontextlost', onContextLost);
    step(last);
    return teardown;
  }, [pack, physics, readRig, reducedMotion, rig]);

  return (
    <div
      {...handlers}
      ref={register}
      className="pet-puppet"
      {...(interactive
        ? {
            role: 'button' as const,
            tabIndex: 0,
            'aria-keyshortcuts': 'Enter Shift+F10',
            'aria-label': name === null || name === '' ? '桌宠角色' : `桌宠 ${name}`,
          }
        : { 'aria-hidden': true as const })}
      data-testid="pet-avatar"
      data-renderer="puppet"
      data-state={state}
      data-expression={expression}
      data-figure={id}
      data-dragging={dragging}
      style={{
        aspectRatio: `${artboard.width} / ${artboard.height}`,
        ['--pet-puppet-foot' as string]: `${anchors.footBaselineY * 100}%`,
      }}
    >
      <div className="pet-puppet__pose" ref={poseRef}>
        <canvas ref={canvasRef} hidden />
        {pack.previewUrl !== null ? (
          <img src={pack.previewUrl} alt="" draggable={false} />
        ) : (
          <svg
            className="pet-puppet__fallback"
            data-testid="pet-puppet-fallback"
            viewBox="0 0 160 160"
            aria-hidden="true"
            focusable="false"
          >
            <ellipse
              cx="80"
              cy="82"
              rx="50"
              ry="48"
              fill="var(--pet-body, #e8eef6)"
              stroke="var(--pet-border, #7c8aa5)"
              strokeWidth="4"
            />
            <ellipse cx="80" cy="88" rx="36" ry="32" fill="var(--pet-face, #ffffff)" />
            <circle cx="66" cy="84" r="5" fill="var(--pet-eye, #3b465c)" />
            <circle cx="94" cy="84" r="5" fill="var(--pet-eye, #3b465c)" />
            <path
              d="M72 102 Q80 108 88 102"
              fill="none"
              stroke="var(--pet-eye, #3b465c)"
              strokeWidth="3.5"
              strokeLinecap="round"
            />
          </svg>
        )}
      </div>
    </div>
  );
}
