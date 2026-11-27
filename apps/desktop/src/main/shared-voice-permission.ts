import type { Session, WebContents } from 'electron';
import type { SharedVoiceController } from './shared-voice-controller.js';
/** Require an owned microphone task on the exact trusted main frame. */
export function installSharedVoicePermission(
  session: Session,
  voice: Pick<SharedVoiceController, 'microphoneAllowed'>,
): void {
  const allowed = (contents: WebContents | null, requestingUrl: string | undefined) =>
    !!contents &&
    !contents.isDestroyed() &&
    contents.getURL() === requestingUrl &&
    voice.microphoneAllowed(contents.mainFrame);
  session.setPermissionCheckHandler(
    (contents, permission, _origin, details) =>
      permission === 'media' &&
      details.mediaType === 'audio' &&
      details.isMainFrame &&
      allowed(contents, details.requestingUrl),
  );
  session.setPermissionRequestHandler((contents, permission, respond, details) =>
    respond(
      permission === 'media' &&
        details.isMainFrame &&
        'mediaTypes' in details &&
        Array.isArray(details.mediaTypes) &&
        details.mediaTypes.length > 0 &&
        details.mediaTypes.every((type) => type === 'audio') &&
        allowed(contents, details.requestingUrl),
    ),
  );
  session.setDisplayMediaRequestHandler((_request, respond) => respond({}));
}
