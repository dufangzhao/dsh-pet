import { readFile } from 'node:fs/promises';
import {
  VOICE_CONNECTION_TEST_TIMEOUT_MS,
  makeError,
  type SpeechView,
  type VoiceConnectionCheck,
  type VoiceConnectionTest,
  type VoiceView,
} from '@pet/contracts';
import { KernelFault } from '@pet/host-kernel';

/** The request selects the saved binding. Test inputs stay owned by the service. */
export function voiceConnectionTest(value: unknown): VoiceConnectionTest {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new KernelFault('invalid-input');
  const { providerRef, bindingId, expectedFeatureRevision } = value as Record<string, unknown>;
  if (
    Object.keys(value).length !== 3 ||
    typeof providerRef !== 'string' ||
    providerRef.length > 256 ||
    !/^[a-z][a-z0-9.-]*\/[a-z][a-z0-9.-]*$/.test(providerRef) ||
    typeof bindingId !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(bindingId) ||
    typeof expectedFeatureRevision !== 'number' ||
    !Number.isSafeInteger(expectedFeatureRevision) ||
    expectedFeatureRevision < 0
  )
    throw new KernelFault('invalid-input');
  return { providerRef, bindingId, expectedFeatureRevision };
}

export async function voiceConnectionSample(signal: AbortSignal): Promise<{
  samples: number;
  pcm: AsyncIterable<Uint8Array>;
}> {
  // “Hello, this is a voice test.” Generated offline with Flite (slt, 16 kHz mono s16le).
  const sample = await readFile(new URL('./voice-connection-sample.pcm', import.meta.url), {
    signal,
  });
  const samples = sample.byteLength / 2;
  const bytes = Buffer.alloc(samples * 4);
  for (let i = 0; i < samples; i++) bytes.writeFloatLE(sample.readInt16LE(i * 2) / 32768, i * 4);
  return {
    samples,
    pcm: (async function* () {
      yield bytes;
    })(),
  };
}

export async function runVoiceConnectionTest<T extends VoiceView | SpeechView>(
  input: VoiceConnectionTest,
  signal: AbortSignal,
  read: () => Promise<T>,
  infer: (signal: AbortSignal) => Promise<void>,
): Promise<T> {
  const current = (view: T) => {
    const provider = view.providers.find((p) => p.providerRef === input.providerRef);
    if (
      view.feature.source !== 'ready' ||
      view.feature.providerRef !== input.providerRef ||
      view.feature.configRevision !== input.expectedFeatureRevision ||
      provider?.bindingId !== input.bindingId
    )
      throw new KernelFault('conflict');
    return provider;
  };
  const initial = current(await read());
  if (initial.readiness !== 'configured') throw new KernelFault('not-ready');
  const timeout = AbortSignal.timeout(VOICE_CONNECTION_TEST_TIMEOUT_MS);
  const testSignal = AbortSignal.any([signal, timeout]);
  const identity = {
    providerRef: input.providerRef,
    bindingId: input.bindingId,
    featureRevision: input.expectedFeatureRevision,
  };
  let onTimeout = () => {};
  const deadline = new Promise<void>((resolve) => {
    onTimeout = () => resolve();
    timeout.addEventListener('abort', onTimeout, { once: true });
  });
  let connectionCheck: VoiceConnectionCheck;
  try {
    testSignal.throwIfAborted();
    // Source tasks stay tracked while inference finishes cancellation and cleanup.
    await Promise.race([infer(testSignal), deadline]);
    testSignal.throwIfAborted();
    connectionCheck = { ...identity, status: 'passed', error: null };
  } catch (error) {
    connectionCheck = {
      ...identity,
      status: 'failed',
      error: timeout.aborted
        ? makeError('timeout')
        : error instanceof KernelFault
          ? error.error
          : makeError('unavailable'),
    };
  } finally {
    timeout.removeEventListener('abort', onTimeout);
  }
  signal.throwIfAborted();
  const view = await read();
  const final = current(view);
  if (
    final.readiness !== 'configured' ||
    final.configRevision !== initial.configRevision ||
    final.credential.version !== initial.credential.version
  )
    throw new KernelFault('conflict');
  signal.throwIfAborted();
  return { ...view, connectionCheck };
}
