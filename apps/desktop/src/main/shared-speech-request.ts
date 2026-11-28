import {
  isDesktopSpeechReady,
  isDesktopSpeechConsume,
  isDesktopSpeechPlayback,
  isDesktopSpeechReleased,
  isSpeechProviderCommand,
  isSpeechRemoteBinding,
  LOCAL_ID_PATTERN,
  makeError,
  type DesktopSpeechBridge,
  type DesktopSpeechState,
  type Result,
  type SpeechView,
} from '@pet/contracts';
import { jsonPreflight } from '@pet/contracts/validation';
import { exactKeys, record, KernelFault } from '@pet/host-kernel';
import type { DemoRequestSource } from './demo-request.js';
import { isTrustedPetSource } from './ipc-request.js';
import type { SharedSpeechController } from './shared-speech-controller.js';
import type { CompanionSpeechService, CompanionSpeechSession } from './companion-speech-service.js';
export type DesktopSpeechAction = Exclude<
  keyof DesktopSpeechBridge,
  'version' | 'onChanged' | 'onAudio'
>;
const fail = (code: Parameters<typeof makeError>[0]): Result<never> => ({
  ok: false,
  error: makeError(code, false),
});
export async function handleDesktopSpeechRequest(
  source: DemoRequestSource,
  frame: object | null,
  action: DesktopSpeechAction,
  args: readonly unknown[],
  controller: Pick<
    SharedSpeechController,
    'getState' | 'stop' | 'playerReady' | 'consume' | 'reportPlayback' | 'reportReleased'
  >,
  service: CompanionSpeechService,
  setEnabled: (
    source: DemoRequestSource,
    session: CompanionSpeechSession,
    enabled: boolean,
  ) => Promise<Result<DesktopSpeechState>>,
  setSpeechEnabled: (
    source: DemoRequestSource,
    session: CompanionSpeechSession,
    enabled: boolean,
  ) => Promise<Result<SpeechView>>,
): Promise<Result<unknown>> {
  if (!frame || !isTrustedPetSource(source) || (source.role !== 'pet' && source.role !== 'console'))
    return fail('permission-denied');
  if (action === 'getState')
    return args.length === 0 ? controller.getState() : fail('invalid-input');
  if (args.length !== 1) return fail('invalid-input');
  const checked = jsonPreflight(args[0]);
  const input = checked.ok ? record(checked.value) : null;
  if (!input) return fail('invalid-input');
  try {
    // Exact old Pet frame may release its own resources before any current source/token lookup.
    if (['playerReady', 'consume', 'reportPlayback', 'reportReleased'].includes(action)) {
      if (source.role !== 'pet') return fail('permission-denied');
      switch (action) {
        case 'playerReady':
          return isDesktopSpeechReady(input)
            ? controller.playerReady(input, frame)
            : fail('invalid-input');
        case 'consume':
          return isDesktopSpeechConsume(input)
            ? controller.consume(input, frame)
            : fail('invalid-input');
        case 'reportPlayback':
          return isDesktopSpeechPlayback(input)
            ? controller.reportPlayback(input, frame)
            : fail('invalid-input');
        case 'reportReleased':
          return isDesktopSpeechReleased(input)
            ? controller.reportReleased(input, frame)
            : fail('invalid-input');
      }
    }
    if (
      typeof input['connectionId'] !== 'string' ||
      !new RegExp(LOCAL_ID_PATTERN).test(input['connectionId'])
    )
      return fail('invalid-input');
    const target = { connectionId: input['connectionId'] };
    if (action === 'stop')
      return exactKeys(input, ['connectionId']) ? controller.stop(target) : fail('invalid-input');
    if (action === 'setEnabled')
      return exactKeys(input, ['connectionId', 'enabled']) && typeof input['enabled'] === 'boolean'
        ? await setEnabled(source, service.speechSession(target), input['enabled'])
        : fail('invalid-input');
    if (action === 'setSpeechEnabled')
      return exactKeys(input, ['connectionId', 'enabled']) && typeof input['enabled'] === 'boolean'
        ? await setSpeechEnabled(source, service.speechSession(target), input['enabled'])
        : fail('invalid-input');
    if (action === 'readSpeech')
      return exactKeys(input, ['connectionId'])
        ? service.speechSession(target).readSpeech()
        : fail('invalid-input');
    if (action === 'readTtsCatalog' || action === 'testTtsConnection') {
      const binding = { providerRef: input['providerRef'], bindingId: input['bindingId'] };
      if (!isSpeechRemoteBinding(binding)) return fail('invalid-input');
      if (action === 'readTtsCatalog')
        return exactKeys(input, ['connectionId', 'providerRef', 'bindingId'])
          ? await service.speechSession(target).catalog(binding)
          : fail('invalid-input');
      const expectedFeatureRevision = input['expectedFeatureRevision'];
      return exactKeys(input, [
        'connectionId',
        'providerRef',
        'bindingId',
        'expectedFeatureRevision',
      ]) &&
        typeof expectedFeatureRevision === 'number' &&
        Number.isSafeInteger(expectedFeatureRevision) &&
        expectedFeatureRevision >= 0
        ? await service
            .speechSession(target)
            .testConnection({ ...binding, expectedFeatureRevision })
        : fail('invalid-input');
    }
    if (action === 'saveTtsProvider')
      return exactKeys(input, ['connectionId', 'command']) &&
        isSpeechProviderCommand(input['command'])
        ? service.speechSession(target).saveProvider(input['command'])
        : fail('invalid-input');
    return fail('invalid-input');
  } catch (error) {
    return fail(error instanceof KernelFault ? error.error.code : 'unavailable');
  }
}
