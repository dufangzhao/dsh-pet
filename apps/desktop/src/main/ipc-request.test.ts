import { describe, expect, it, vi } from 'vitest';
import { PET_IPC, type PetSnapshot, type PetState } from '@pet/contracts';
import {
  handlePetRequest,
  isTrustedPetSource,
  readPetRequestSource,
  sendPetCursor,
  sendPetGaze,
  type PetActions,
  type PetRequestSource,
} from './ipc-request.js';
const source: PetRequestSource = {
  senderId: 1,
  expectedId: 1,
  mainFrame: true,
  frameUrl: 'file:///pet/index.html',
  expectedUrl: 'file:///pet/index.html',
};
describe('Electron IPC source', () => {
  const frame = { url: source.expectedUrl };
  const sender = { id: source.senderId, isDestroyed: () => false, mainFrame: frame };
  const target = { isDestroyed: () => false, webContents: sender };

  it('returns the same trusted main frame read from the invoke event', () => {
    const senderFrame = vi.fn(() => frame);
    const request = readPetRequestSource(
      {
        sender,
        get senderFrame() {
          return senderFrame();
        },
      },
      target,
      source.expectedUrl,
    );
    expect(request.source).toEqual(source);
    expect(request.frame).toBe(frame);
    expect(senderFrame).toHaveBeenCalledTimes(1);
    expect(
      isTrustedPetSource(
        readPetRequestSource({ sender, senderFrame: { ...frame } }, target, source.expectedUrl)
          .source,
      ),
    ).toBe(false);
  });

  it('denies a queued request when reading its WebContents throws during shutdown', () => {
    const closing = {
      ...target,
      get webContents(): typeof sender {
        throw new TypeError('Object has been destroyed');
      },
    };
    const request = readPetRequestSource(
      { sender, senderFrame: frame },
      closing,
      source.expectedUrl,
    );
    expect(isTrustedPetSource(request.source)).toBe(false);
    expect(request.frame).toBeNull();
  });

  it('denies a request when its matching frame is disposed before the URL is read', () => {
    const disposedFrame = {
      get url(): string {
        throw new Error('Render frame was disposed before WebFrameMain could be accessed');
      },
    };
    const contents = { ...sender, mainFrame: disposedFrame };
    const request = readPetRequestSource(
      { sender: contents, senderFrame: disposedFrame },
      { ...target, webContents: contents },
      source.expectedUrl,
    );
    expect(isTrustedPetSource(request.source)).toBe(false);
    expect(request.frame).toBeNull();
  });
});

it('forwards window-local cursor events only to the exact pet URL', () => {
  const send = vi.fn();
  const contents = { getURL: vi.fn(() => source.expectedUrl), send };
  const point = { x: 12, y: 34 };
  sendPetCursor(contents, source.expectedUrl, point);
  for (const url of ['file:///console/index.html', source.expectedUrl + '?other=1', '']) {
    contents.getURL.mockReturnValue(url);
    sendPetCursor(contents, source.expectedUrl, point);
  }
  expect(send).toHaveBeenCalledExactlyOnceWith(PET_IPC.cursor, point);
});

it('sends gaze updates and resets only to the exact pet URL', () => {
  const send = vi.fn();
  const contents = { getURL: vi.fn(() => source.expectedUrl), send };
  const gaze = { x: 1, y: -0.5 };
  sendPetGaze(contents, source.expectedUrl, gaze);
  sendPetGaze(contents, source.expectedUrl, null);
  contents.getURL.mockReturnValue(source.expectedUrl + '#elsewhere');
  sendPetGaze(contents, source.expectedUrl, gaze);
  sendPetGaze(undefined, source.expectedUrl, gaze);
  expect(send.mock.calls).toEqual([
    [PET_IPC.gaze, gaze],
    [PET_IPC.gaze, null],
  ]);
});

const snapshot: PetSnapshot = {
  state: 'idle',
  bounds: { x: 0, y: 0, width: 380, height: 420 },
  displayId: 1,
  displayCount: 1,
  scaleFactor: 1,
  clickThrough: true,
  dragging: false,
  velocityX: 0,
  velocityY: 0,
  locomotion: 'still',
  facing: 'left',
};
function setup() {
  const calls: string[] = [];
  const actions: PetActions = {
    getSnapshot() {
      calls.push('snapshot');
      return snapshot;
    },
    setInteraction(value: boolean) {
      calls.push('interaction:' + value);
    },
    beginDrag() {
      calls.push('start');
    },
    endDrag() {
      calls.push('end');
    },
    walkTo(target, speed) {
      calls.push('walk:' + target + ':' + speed);
    },
    stopWalk() {
      calls.push('stop');
    },
    setState(value: PetState) {
      calls.push(value);
    },
    quit() {
      calls.push('quit');
    },
  };
  return { actions, calls };
}
describe('M0 IPC boundary', () => {
  it.each([
    { senderId: 2 },
    { mainFrame: false },
    { frameUrl: 'https://evil.invalid' },
    { frameUrl: 'file:///pet/index.html?spoof=1' },
    { frameUrl: 'file:///pet/index.html/evil' },
  ])('rejects untrusted source %j without acting', (change) => {
    const s = setup();
    expect(handlePetRequest({ ...source, ...change }, PET_IPC.quit, [], s.actions)).toEqual({
      ok: false,
      error: 'untrusted-sender',
    });
    expect(s.calls).toEqual([]);
  });
  it.each([PET_IPC.changed, 'fs:read', 'ipc:invoke', ''])(
    'rejects unknown/request-ineligible channel %s',
    (channel) => {
      const s = setup();
      expect(handlePetRequest(source, channel, [], s.actions).ok).toBe(false);
      expect(s.calls).toEqual([]);
    },
  );
  it.each([null, {}, 'true', 1, undefined])('rejects invalid interaction argument %j', (value) => {
    const s = setup();
    expect(handlePetRequest(source, PET_IPC.interaction, [value], s.actions).ok).toBe(false);
    expect(s.calls).toEqual([]);
  });
  it('rejects extra arguments and unknown state', () => {
    const s = setup();
    expect(handlePetRequest(source, PET_IPC.dragStart, [1], s.actions).ok).toBe(false);
    expect(handlePetRequest(source, PET_IPC.preview, ['recording'], s.actions).ok).toBe(false);
    expect(s.calls).toEqual([]);
  });
  it('routes only declared actions and returns snapshots', () => {
    const s = setup();
    expect(handlePetRequest(source, PET_IPC.preview, ['thinking'], s.actions)).toEqual({
      ok: true,
      value: snapshot,
    });
    expect(s.calls).toEqual(['thinking', 'snapshot']);
  });
  it('accepts named or proportional walk targets and a strict optional speed', () => {
    const s = setup();
    expect(handlePetRequest(source, PET_IPC.walkTo, ['left'], s.actions).ok).toBe(true);
    expect(handlePetRequest(source, PET_IPC.walkTo, [0.25, 100], s.actions).ok).toBe(true);
    expect(handlePetRequest(source, PET_IPC.stopWalk, [], s.actions).ok).toBe(true);
    expect(s.calls).toEqual([
      'walk:left:undefined',
      'snapshot',
      'walk:0.25:100',
      'snapshot',
      'stop',
      'snapshot',
    ]);
  });
  it.each([
    [],
    [NaN],
    [Infinity],
    [-0.01],
    [1.01],
    ['0.5'],
    [{ x: 0 }],
    ['left', null],
    ['center', undefined],
    ['right', 0],
    ['left', 1001],
    ['right', 10, 'extra'],
  ] as readonly (readonly unknown[])[])('rejects malformed walk request %j', (...args) => {
    const s = setup();
    expect(handlePetRequest(source, PET_IPC.walkTo, args, s.actions)).toEqual({
      ok: false,
      error: 'invalid-request',
    });
    expect(handlePetRequest(source, PET_IPC.stopWalk, ['extra'], s.actions).ok).toBe(false);
    expect(s.calls).toEqual([]);
  });
  it('acknowledges quit without exposing host internals', () => {
    const s = setup();
    expect(handlePetRequest(source, PET_IPC.quit, [], s.actions)).toEqual({
      ok: true,
      value: null,
    });
    expect(s.calls).toEqual(['quit']);
  });
  it('redacts host failures', () => {
    const s = setup();
    s.actions.getSnapshot = () => {
      throw new Error('private-host-data');
    };
    expect(handlePetRequest(source, PET_IPC.snapshot, [], s.actions)).toEqual({
      ok: false,
      error: 'unavailable',
    });
  });
});
