import { expect, it } from 'vitest';
import type { Session, WebContents } from 'electron';
import { installSharedVoicePermission } from './shared-voice-permission.js';
it('admits audio for the active Pet or Settings frame and denies other media and documents', () => {
  let check: NonNullable<Parameters<Session['setPermissionCheckHandler']>[0]> = () => false;
  let request: NonNullable<Parameters<Session['setPermissionRequestHandler']>[0]> = (
    _c,
    _p,
    respond,
  ) => respond(false);
  const frame = {};
  const petFrame = {};
  let leased: object | null = frame;
  const url = 'file:///console/index.html';
  const petUrl = 'file:///pet/index.html';
  const webContents = (mainFrame: object, url: string) =>
    ({ mainFrame, getURL: () => url, isDestroyed: () => false }) as unknown as WebContents;
  const contents = webContents(frame, url);
  const pet = webContents(petFrame, petUrl);
  const session = {
    setPermissionCheckHandler(fn: typeof check) {
      check = fn;
    },
    setPermissionRequestHandler(fn: typeof request) {
      request = fn;
    },
    setDisplayMediaRequestHandler() {},
  } as unknown as Session;
  installSharedVoicePermission(session, { microphoneAllowed: (owner) => owner === leased });
  const details = { isMainFrame: true, requestingUrl: url, mediaType: 'audio' } as const;
  expect(check(contents, 'media', 'file://', details)).toBe(true);
  expect(check(contents, 'media', 'file://', { ...details, isMainFrame: false })).toBe(false);
  expect(check(contents, 'media', 'file://', { ...details, mediaType: 'video' })).toBe(false);
  expect(check(contents, 'notifications', 'file://', details)).toBe(false);
  expect(check(webContents({}, url), 'media', 'file://', details)).toBe(false);
  expect(check(contents, 'media', 'file://', { ...details, requestingUrl: petUrl })).toBe(false);
  expect(check(pet, 'media', 'file://', { ...details, requestingUrl: petUrl })).toBe(false);
  leased = petFrame;
  expect(check(pet, 'media', 'file://', { ...details, requestingUrl: petUrl })).toBe(true);
  expect(check(contents, 'media', 'file://', details)).toBe(false);
  let allowed = false;
  const respond = (value: boolean) => {
    allowed = value;
  };
  const petDetails = { ...details, requestingUrl: petUrl };
  request(pet, 'media', respond, { ...petDetails, mediaTypes: ['audio'] });
  expect(allowed).toBe(true);
  for (const mediaTypes of [[], ['video'], ['audio', 'video']] as Array<Array<'audio' | 'video'>>) {
    request(pet, 'media', respond, { ...petDetails, mediaTypes });
    expect(allowed).toBe(false);
  }
  leased = null;
  expect(check(pet, 'media', 'file://', petDetails)).toBe(false);
  request(pet, 'media', respond, { ...petDetails, mediaTypes: ['audio'] });
  expect(allowed).toBe(false);
});
