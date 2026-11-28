import { expect, it, vi } from 'vitest';
import { SPEECH_FORMAT, SPEECH_PROTOCOL, makeError, type Result } from '@pet/contracts';
import { handleDesktopSpeechRequest } from './shared-speech-request.js';
import { initialDesktopSpeechState } from './shared-speech-controller.js';
import type { CompanionSpeechSession, CompanionSpeechService } from './companion-speech-service.js';
const ok = async (): Promise<Result<null>> => ({ ok: true, value: null });
const unavailable = async <T>(): Promise<Result<T>> => ({
  ok: false,
  error: makeError('unavailable', false),
});
it('admits Pet and Settings configuration, with exact Pet cleanup independent of a service lookup', async () => {
  const controller = {
    getState: vi.fn(async () => ({ ok: true as const, value: initialDesktopSpeechState() })),
    stop: vi.fn(async () => ({ ok: true as const, value: initialDesktopSpeechState() })),
    playerReady: vi.fn(ok),
    consume: vi.fn(ok),
    reportPlayback: vi.fn(ok),
    reportReleased: vi.fn(ok),
  };
  const session: CompanionSpeechSession = {
    connectionId: 'connection',
    clientId: 'client',
    agentId: 'agent',
    serviceEpoch: 'epoch',
    signal: new AbortController().signal,
    isCurrent: async () => false,
    baseline: unavailable,
    readSpeech: unavailable,
    saveProvider: vi.fn<CompanionSpeechSession['saveProvider']>(unavailable),
    catalog: unavailable,
    setEnabled: unavailable,
    testConnection: vi.fn<CompanionSpeechSession['testConnection']>(unavailable),
    begin: unavailable,
    reserve: unavailable,
    consumeAudio: unavailable,
    status: unavailable,
    cancel: unavailable,
  };
  const service: CompanionSpeechService = {
    getState: unavailable,
    speechSession: vi.fn(() => session),
    onSpeechEvent: () => () => {},
    onSpeechRetiring: () => () => {},
  };
  const source = {
    senderId: 1,
    expectedId: 1,
    mainFrame: true,
    frameUrl: 'file:///pet.html',
    expectedUrl: 'file:///pet.html',
    role: 'pet' as const,
  };
  const frame = {};
  const setEnabled = vi.fn(async () => controller.getState());
  const setSpeechEnabled = vi.fn(() => session.readSpeech());
  const call = (
    caller: Parameters<typeof handleDesktopSpeechRequest>[0],
    action: Parameters<typeof handleDesktopSpeechRequest>[2],
    args: unknown[],
  ) =>
    handleDesktopSpeechRequest(
      caller,
      frame,
      action,
      args,
      controller,
      service,
      setEnabled,
      setSpeechEnabled,
    );
  const identity = {
    connectionId: 'old-connection',
    utteranceId: 'utterance',
    clientId: 'client',
    agentId: 'agent',
    serviceEpoch: 'epoch',
    utteranceBindingId: 'whole',
    segmentIndex: 0,
    requestId: 'request',
    playbackId: 'playback',
    localOwner: { pluginId: 'pet.speech-output', instanceId: 'default', generation: 1 },
    localTaskId: 'task',
    localStreamId: 'stream',
    remoteBinding: { providerRef: 'pet.tts-magpie/magpie', bindingId: 'binding' },
  };
  const released = { ...identity, sequence: 4, cleanup: 'settled' };
  expect(await call(source, 'reportReleased', [released])).toEqual({ ok: true, value: null });
  expect(service.speechSession).not.toHaveBeenCalled();
  expect(controller.reportReleased).toHaveBeenCalledWith(released, frame);
  const settings = { ...source, role: 'console' as const };
  expect(await call(settings, 'reportReleased', [released])).toMatchObject({
    ok: false,
    error: { code: 'permission-denied' },
  });
  expect(
    await call({ ...source, mainFrame: false }, 'playerReady', [
      { ...identity, sequence: 0, format: SPEECH_FORMAT },
    ]),
  ).toMatchObject({ ok: false });
  expect(
    await call(source, 'consume', [{ ...identity, sequence: 1, byteLength: 2 }, new Uint8Array(2)]),
  ).toMatchObject({ ok: false });
  expect(
    await call(source, 'consume', [{ ...identity, sequence: 1, byteLength: 3 }]),
  ).toMatchObject({
    ok: false,
  });
  const command = {
    providerRef: 'pet.tts-magpie/magpie',
    expectedRevision: 1,
    settings: {
      baseUrl: 'https://gateway.example',
      modelRef: '',
      authMode: 'gateway-key',
      protocol: SPEECH_PROTOCOL,
      voice: 'Mia',
    },
  };
  const args = [{ connectionId: 'connection', command }];
  await call(source, 'saveTtsProvider', args);
  await call(settings, 'saveTtsProvider', args);
  expect(session.saveProvider).toHaveBeenCalledWith(command);
  expect(session.saveProvider).toHaveBeenCalledTimes(2);
  expect(
    await call(settings, 'readSpeech', [{ connectionId: 'connection', url: 'https://other' }]),
  ).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
  const enable = { connectionId: 'connection', enabled: true };
  expect(await call(source, 'setEnabled', [{ ...enable, pluginId: 'pet.other' }])).toMatchObject({
    ok: false,
    error: { code: 'invalid-input' },
  });
  expect(setEnabled).not.toHaveBeenCalled();
  expect((await call(source, 'setEnabled', [enable])).ok).toBe(true);
  expect(service.speechSession).toHaveBeenLastCalledWith({ connectionId: 'connection' });
  expect(setEnabled).toHaveBeenCalledWith(source, session, true);

  const selection = { providerRef: command.providerRef, bindingId: 'binding' };
  expect(
    await call(source, 'testTtsConnection', [{ ...selection, connectionId: 'connection' }]),
  ).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
  expect(session.testConnection).not.toHaveBeenCalled();
  const test = { ...selection, expectedFeatureRevision: 3 };
  await call(source, 'testTtsConnection', [{ ...test, connectionId: 'connection' }]);
  expect(session.testConnection).toHaveBeenCalledExactlyOnceWith(test);
  expect(controller.playerReady).not.toHaveBeenCalled();
  await call(source, 'setSpeechEnabled', [enable]);
  expect(setSpeechEnabled).toHaveBeenCalledExactlyOnceWith(source, session, true);
});
