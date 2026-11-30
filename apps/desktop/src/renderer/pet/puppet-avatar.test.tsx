import {
  createDocument,
  type StateData,
  type StateMachineData,
  type TransitionData,
} from '@openbone/core';
import { Skeleton, StateMachineInstance } from '@openbone/runtime';
import type { AvatarPackDescriptor } from '@pet/contracts';
import type * as ReactModule from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { AvatarStage, isPuppetRenderable, type AvatarStageProps } from './AvatarStage.js';
import { PuppetAvatar, preservePuppetOneShots } from './PuppetAvatar.js';
import { consumeAction } from './avatar-script-player.js';

const mount = vi.hoisted(() => ({
  refs: [] as { current: unknown }[],
  effects: [] as (() => void | (() => void))[],
  state: undefined as unknown,
  setState: undefined as ((value: unknown) => void) | undefined,
  active: false,
}));

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof ReactModule>();
  return {
    ...react,
    useRef(initial: unknown) {
      if (!mount.active) return react.useRef(initial);
      const ref = { current: initial };
      mount.refs.push(ref);
      return ref;
    },
    useLayoutEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
      if (mount.active) mount.effects.push(effect);
      else react.useLayoutEffect(effect, deps);
    },
    useState(initial: unknown) {
      return mount.active
        ? [mount.state !== undefined ? mount.state : initial, mount.setState ?? (() => undefined)]
        : react.useState(initial);
    },
  };
});

const pack: AvatarPackDescriptor = {
  origin: 'user',
  manifest: {
    schemaVersion: 1,
    id: 'rig-fixture',
    name: '骨骼形象',
    version: '1.0.0',
    author: 'test',
    license: 'MIT',
    description: 'Puppet renderer fixture',
    renderer: 'puppet',
    rig: { src: 'rig.obonb', stateMachine: 'pet' },
    preview: 'preview.webp',
    canvas: { width: 160, height: 200 },
    anchors: { footBaselineY: 0.94 },
    hitRegions: { head: [], body: [] },
    physics: {
      idleBreathAmp: 0,
      idleBreathPeriodMs: 2800,
      grabSwingStiffness: 0.14,
      grabSwingDamping: 0.84,
      grabMaxTiltDeg: 14,
      landSquashAmp: 0,
      walkSpeedPxPerSec: 78,
    },
    states: {},
    expressions: {},
    actions: { wave: { durationMs: 800 } },
    vocab: { actions: {}, expressions: {} },
  },
  assetUrls: {},
  previewUrl: 'pet-avatar://pack/rig-fixture/preview.webp',
};

const stage: AvatarStageProps = {
  pack,
  state: 'idle',
  expression: 'neutral',
  figure: 'rig-fixture',
};

describe('PuppetAvatar stage', () => {
  it('keeps the preview, aspect ratio and button semantics before WebGL initializes', () => {
    const html = renderToStaticMarkup(<AvatarStage {...stage} name="骨骼形象" />);
    expect(html).toContain('data-testid="pet-avatar"');
    expect(html).toContain('data-renderer="puppet"');
    expect(html).toContain('role="button"');
    expect(html).toContain('aria-label="桌宠 骨骼形象"');
    expect(html).toContain('aspect-ratio:160 / 200');
    expect(html).toContain('<canvas hidden="">');
    expect(html).toContain(`src="${pack.previewUrl}"`);
    const preview = renderToStaticMarkup(<AvatarStage {...stage} interactive={false} />);
    expect(preview).toContain('aria-hidden="true"');
    expect(preview).not.toContain('role="button"');
  });

  it('renders a visible fallback silhouette for valid puppet packs without a preview image', () => {
    const noPreview: AvatarPackDescriptor = {
      ...pack,
      manifest: { ...pack.manifest, preview: null },
      previewUrl: null,
    };
    const desktopHtml = renderToStaticMarkup(
      <AvatarStage {...stage} pack={noPreview} name="无预览骨骼" />,
    );
    expect(desktopHtml).toContain('data-renderer="puppet"');
    expect(desktopHtml).toContain('data-testid="pet-puppet-fallback"');
    expect(desktopHtml).not.toContain('<img');
    expect(desktopHtml.match(/data-testid="pet-avatar"/g)?.length).toBe(1);

    const consoleHtml = renderToStaticMarkup(
      <AvatarStage {...stage} pack={noPreview} interactive={false} />,
    );
    expect(consoleHtml).toContain('data-testid="pet-puppet-fallback"');
    expect(consoleHtml).toContain('aria-hidden="true"');
    expect(consoleHtml).not.toContain('role="button"');
  });

  it('keeps the canvas hidden and skips rig loading when WebGL2 is unavailable', () => {
    const props = {
      pack,
      state: 'idle',
      expression: 'neutral',
      dragging: false,
      reducedMotion: false,
      action: null,
      snapshot: null,
    } as const;
    const readRig = vi.fn();
    const canvas = { getContext: vi.fn(() => null), hidden: true };
    mount.refs.length = 0;
    mount.effects.length = 0;
    mount.active = true;
    try {
      PuppetAvatar({ ...props, readRig });
    } finally {
      mount.active = false;
    }
    mount.refs[1]!.current = canvas;
    for (const effect of mount.effects) effect();
    expect(canvas.getContext).toHaveBeenCalledWith(
      'webgl2',
      expect.objectContaining({ alpha: true }),
    );
    expect(canvas.hidden).toBe(true);
    expect(readRig).not.toHaveBeenCalled();
  });

  it('tears down observers, listeners and renderer immediately when rendering fails', () => {
    const doc = createDocument('fail-fixture', { width: 160, height: 200 });
    const machine: StateMachineData = {
      id: 'pet',
      name: 'pet',
      listeners: [],
      bindings: [],
      scripts: [],
      inputs: [
        { id: 'state', name: 'state', type: 'string', default: 'idle' },
        { id: 'expression', name: 'expression', type: 'string', default: 'neutral' },
        { id: 'blinkOn', name: 'blinkOn', type: 'bool', default: true },
        { id: 'gazeX', name: 'gazeX', type: 'number', default: 0 },
        { id: 'gazeY', name: 'gazeY', type: 'number', default: 0 },
      ],
      layers: [
        {
          id: 'body',
          name: 'body',
          entry: 'idle',
          states: [
            { id: 'idle', name: 'idle', type: 'animation', loop: true, speed: 1, x: 0, y: 0 },
          ],
          transitions: [],
        },
      ],
    };
    let released = false;
    const release = vi.fn(() => {
      released = true;
    });
    const render = vi.fn(() => {
      throw new Error('gpu lost');
    });
    const disconnect = vi.fn();
    const originalResizeObserver = globalThis.ResizeObserver;
    const originalWindow = globalThis.window;
    const originalCancel = globalThis.cancelAnimationFrame;
    const removeWindowListener = vi.fn();
    const addWindowListener = vi.fn();
    const removeCanvasListener = vi.fn();
    const addCanvasListener = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect = disconnect;
    } as unknown as typeof ResizeObserver;
    globalThis.window = {
      devicePixelRatio: 1,
      addEventListener: addWindowListener,
      removeEventListener: removeWindowListener,
    } as unknown as Window & typeof globalThis;
    globalThis.cancelAnimationFrame = vi.fn();

    const loadedRig = {
      pack,
      readRig: undefined,
      renderer: { render, drawCalls: 0, dispose: vi.fn() },
      skeleton: doc,
      machine,
      release,
      isReleased: () => released,
    };

    try {
      const props = {
        pack,
        state: 'idle',
        expression: 'neutral',
        dragging: false,
        reducedMotion: true,
        action: null,
        snapshot: null,
      } as const;
      mount.refs.length = 0;
      mount.effects.length = 0;
      mount.active = true;
      mount.state = loadedRig;
      try {
        PuppetAvatar(props);
      } finally {
        mount.state = undefined;
        mount.active = false;
      }
      const pose = { clientWidth: 160, clientHeight: 200, style: { transform: 'scale(1)' } };
      const canvas = {
        hidden: false,
        width: 0,
        height: 0,
        addEventListener: addCanvasListener,
        removeEventListener: removeCanvasListener,
      };
      mount.refs[0]!.current = pose;
      mount.refs[1]!.current = canvas;
      // Run the runtime effect (index 5 after latest/landing/hover/shake/load effects).
      const runtimeCleanup = mount.effects.at(-1)?.();
      expect(render).toHaveBeenCalledTimes(1);
      expect(canvas.hidden).toBe(true);
      expect(pose.style.transform).toBe('');
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(removeWindowListener).toHaveBeenCalledWith('resize', expect.any(Function));
      expect(removeCanvasListener).toHaveBeenCalledWith('webglcontextlost', expect.any(Function));
      expect(release).toHaveBeenCalledTimes(1);
      // Unmount cleanup is idempotent and does not double-disconnect.
      runtimeCleanup?.();
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledTimes(1);

      // Toggling reducedMotion after failure must not re-attach or call the disposed renderer.
      mount.refs.length = 0;
      mount.effects.length = 0;
      mount.active = true;
      mount.state = loadedRig;
      try {
        PuppetAvatar({ ...props, reducedMotion: false });
      } finally {
        mount.state = undefined;
        mount.active = false;
      }
      mount.refs[0]!.current = pose;
      mount.refs[1]!.current = canvas;
      mount.effects.at(-1)?.();
      expect(render).toHaveBeenCalledTimes(1);
      expect(addCanvasListener).toHaveBeenCalledTimes(1);
      expect(canvas.hidden).toBe(true);
    } finally {
      warn.mockRestore();
      globalThis.ResizeObserver = originalResizeObserver;
      globalThis.window = originalWindow;
      globalThis.cancelAnimationFrame = originalCancel;
    }
  });

  it('aborts pending rig load and disposes renderer if webglcontextlost fires during readRig', async () => {
    const listeners = new Map<string, () => void>();
    const loseExt = { loseContext: vi.fn() };
    const gl = {
      getExtension: vi.fn((name: string) => (name === 'WEBGL_lose_context' ? loseExt : null)),
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      createProgram: vi.fn(() => ({})),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      deleteShader: vi.fn(),
      getUniformLocation: vi.fn(() => ({})),
      getAttribLocation: vi.fn(() => 0),
      createVertexArray: vi.fn(() => ({})),
      bindVertexArray: vi.fn(),
      createBuffer: vi.fn(() => ({})),
      bindBuffer: vi.fn(),
      createTexture: vi.fn(() => ({})),
      bindTexture: vi.fn(),
      texImage2D: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      blendFunc: vi.fn(),
      blendFuncSeparate: vi.fn(),
      deleteProgram: vi.fn(),
      deleteBuffer: vi.fn(),
      deleteVertexArray: vi.fn(),
      deleteTexture: vi.fn(),
      VERTEX_SHADER: 1,
      FRAGMENT_SHADER: 2,
      COMPILE_STATUS: 3,
      LINK_STATUS: 4,
      ARRAY_BUFFER: 5,
      ELEMENT_ARRAY_BUFFER: 6,
      FLOAT: 7,
      TEXTURE_2D: 8,
      RGBA: 9,
      UNSIGNED_BYTE: 10,
    };
    const canvas = {
      hidden: true,
      getContext: vi.fn(() => gl),
      addEventListener: vi.fn((name: string, fn: () => void) => {
        listeners.set(name, fn);
      }),
      removeEventListener: vi.fn((name: string) => {
        listeners.delete(name);
      }),
    };
    let resolveRig!: (value: { ok: true; value: Uint8Array }) => void;
    const readRig = vi.fn(
      () =>
        new Promise<{ ok: true; value: Uint8Array }>((resolve) => {
          resolveRig = resolve;
        }),
    );
    const setRigSpy = vi.fn();
    const props = {
      pack,
      state: 'idle',
      expression: 'neutral',
      dragging: false,
      reducedMotion: false,
      action: null,
      snapshot: null,
      readRig,
    } as const;
    mount.refs.length = 0;
    mount.effects.length = 0;
    mount.setState = setRigSpy;
    mount.active = true;
    try {
      PuppetAvatar(props);
    } finally {
      mount.active = false;
      mount.setState = undefined;
    }
    mount.refs[1]!.current = canvas;
    // Run the load effect (second-to-last effect, right before runtime effect).
    mount.effects.at(-2)?.();
    expect(readRig).toHaveBeenCalledWith(pack.manifest.id);
    const onLost = listeners.get('webglcontextlost');
    expect(onLost).toBeTypeOf('function');
    // Context lost while readRig is still pending!
    onLost!();
    expect(gl.deleteProgram).toHaveBeenCalled();
    expect(canvas.removeEventListener).toHaveBeenCalledWith('webglcontextlost', onLost);
    // Even after readRig resolves, rig must stay aborted (setRig never receives LoadedRig).
    resolveRig({ ok: true, value: new Uint8Array([1, 2, 3, 4]) });
    await Promise.resolve();
    await Promise.resolve();
    expect(setRigSpy).not.toHaveBeenCalledWith(expect.objectContaining({ pack }));
    expect(canvas.hidden).toBe(true);
  });

  it('routes a rig, a sprite sheet and the built-in SVG through the same stage', () => {
    const manifest = { ...pack.manifest };
    delete manifest.rig;
    const sheet = {
      src: 'idle.webp',
      frameWidth: 160,
      frameHeight: 200,
      frames: 1,
      fps: 1,
      loop: true,
    };
    const sprite: AvatarPackDescriptor = {
      ...pack,
      manifest: { ...manifest, renderer: 'sprite', states: { idle: sheet } },
      assetUrls: { 'idle.webp': 'pet-avatar://pack/rig-fixture/idle.webp' },
    };
    expect(isPuppetRenderable(pack)).toBe(true);
    expect(isPuppetRenderable({ ...pack, manifest })).toBe(false);
    expect(renderToStaticMarkup(<AvatarStage {...stage} />)).toContain('data-renderer="puppet"');
    expect(renderToStaticMarkup(<AvatarStage {...stage} pack={sprite} />)).toContain(
      'data-renderer="sprite"',
    );
    expect(renderToStaticMarkup(<AvatarStage {...stage} pack={null} figure="minimal" />)).toContain(
      '<svg',
    );
  });

  it('sends a native action declared by duration alone through the script entry point', () => {
    const render = vi.fn();
    consumeAction('wave', pack, { render });
    expect(render).toHaveBeenCalledWith('wave', { durationMs: 800 });
  });
});

it('lets OpenBone complete land before idling and still accepts an immediate grab', () => {
  const pose = (id: string, extra: Partial<StateData> = {}): StateData => ({
    id,
    name: id,
    type: 'animation',
    loop: false,
    speed: 1,
    x: 0,
    y: 0,
    ...extra,
  });
  const transition = (from: string, to: string): TransitionData => ({
    id: `${from}-${to}`,
    from,
    to,
    conditions: [{ input: 'state', op: '==', value: to }],
    duration: 0,
    exitTime: null,
  });
  const data: StateMachineData = {
    id: 'pet',
    name: 'pet',
    listeners: [],
    bindings: [],
    scripts: [],
    inputs: [{ id: 'state', name: 'state', type: 'string', default: 'idle' }],
    layers: [
      {
        id: 'body',
        name: 'body',
        entry: 'idle',
        states: [
          pose('idle'),
          pose('grab'),
          pose('land', { animation: 'land', onComplete: 'idle' }),
        ],
        transitions: [
          transition('idle', 'land'),
          transition('land', 'idle'),
          transition('land', 'grab'),
        ],
      },
    ],
  };
  const doc = createDocument('fixture', {
    animations: [{ id: 'land', name: 'land', duration: 0.56, timelines: [], events: [] }],
  });
  const machine = new StateMachineInstance(new Skeleton(doc), preservePuppetOneShots(data));
  machine.setString('state', 'land');
  machine.advance(0.01);
  expect(machine.activeStates['body']).toBe('land');
  machine.setString('state', 'idle');
  machine.advance(0.55);
  expect(machine.activeStates['body']).toBe('land');
  machine.advance(0.01);
  expect(machine.activeStates['body']).toBe('idle');

  machine.setString('state', 'land');
  machine.advance(0.01);
  machine.setString('state', 'grab');
  machine.advance(0.01);
  expect(machine.activeStates['body']).toBe('grab');
  machine.dispose();
});
