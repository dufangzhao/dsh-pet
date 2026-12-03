import {
  CredentialBroker,
  CredentialError,
  credentialPermissionAuthorizer,
  KernelFault,
  MemoryCiphertextStore,
  type SecretRedactor,
} from '@pet/host-kernel';
import {
  withSourceAuthority,
  type CompanionPluginHost,
  type NativeResponseProviderFactory,
} from '@pet/companion-runtime';
import type { PermissionDeclaration } from '@pet/contracts';
import type { ResponseClient } from '@pet/harness-cortico';
import { createNativeProvider } from './native-provider.mjs';

export interface StoredModelCredential {
  readonly broker: CredentialBroker;
  readonly key: string;
  readonly keys: readonly string[];
}

type Generation = Awaited<ReturnType<ResponseClient['respond']>>;

export function createAuthorizedModelClient(
  host: CompanionPluginHost,
  sourcePluginId: string,
  options: {
    baseUrl: string;
    sourcePermissions?: readonly PermissionDeclaration[];
    providerFactory?: NativeResponseProviderFactory;
    redactor?: Pick<SecretRedactor, 'containsValue'>;
  } & (
    { apiKey: string | null; stored?: never } | { apiKey?: never; stored: StoredModelCredential }
  ),
): { client: ResponseClient; close(): Promise<void> } {
  const endpoint = new URL(options.baseUrl);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    !(endpoint.protocol === 'https:' || (endpoint.protocol === 'http:' && loopback)) ||
    (options.apiKey === null && (!loopback || options.providerFactory !== undefined))
  )
    throw new KernelFault('invalid-input');
  // Provisioned secrets are borrowed, never persisted. This is not a plaintext-file cipher fallback.
  const apiKey = options.apiKey;
  const privateBroker =
    apiKey == null
      ? undefined
      : new CredentialBroker({
          store: new MemoryCiphertextStore(),
          cipher: {
            encrypt: async () => {
              throw new CredentialError('unavailable');
            },
            decrypt: async () => {
              throw new CredentialError('unavailable');
            },
          },
          authorize: credentialPermissionAuthorizer(host.permissions),
        });
  if (apiKey != null) privateBroker?.redactor.add(apiKey);
  const broker = options.stored?.broker ?? privateBroker;
  const key = options.stored?.key ?? 'model-api-key';
  const keys = options.stored?.keys ?? [key];
  const safe = (value: unknown): boolean =>
    !broker?.redactor.containsValue(value) && !options.redactor?.containsValue(value);
  return {
    client: {
      async respond(request, generateOptions = {}) {
        let generation: Generation | undefined;
        let originalError: unknown;
        let actualWork: Promise<void> | undefined;
        return withSourceAuthority(
          host,
          sourcePluginId,
          options.sourcePermissions ?? [],
          async (sourceSignal, context) => {
            const run = async (
              client: ResponseClient,
              signal: AbortSignal,
            ): Promise<Generation> => {
              try {
                const result = await client.respond(request, {
                  ...generateOptions,
                  signal,
                  ...(generateOptions.onEvent
                    ? {
                        onEvent: (event) => {
                          if (
                            signal.aborted ||
                            sourceSignal.aborted ||
                            !host.manager.isActive(context.owner)
                          )
                            return;
                          if (!host.verifySource(sourcePluginId))
                            throw new KernelFault('package-changed');
                          if (!safe(event)) throw new KernelFault('permission-denied');
                          generateOptions.onEvent?.(event);
                        },
                      }
                    : {}),
                });
                if (!safe(result)) throw new KernelFault('permission-denied');
                return result;
              } catch (error) {
                throw safe(error) ? error : new KernelFault('permission-denied');
              }
            };
            if (!broker) return run(createNativeProvider(options.baseUrl), sourceSignal);
            try {
              // The broker acquires the source's credential lease; no SDK secret client is exposed.
              await broker.withSecretForHost(
                context.owner,
                keys,
                key,
                { taskId: context.taskId, signal: sourceSignal },
                async (secret, signal) => {
                  actualWork = (async () => {
                    try {
                      const native = (options.providerFactory ?? createNativeProvider)(
                        options.baseUrl,
                        secret,
                      );
                      generation = await run(native, signal);
                    } catch (error) {
                      originalError = safe(error) ? error : new KernelFault('permission-denied');
                    }
                  })();
                  await actualWork;
                  return null;
                },
                apiKey ?? undefined,
              );
            } catch (error) {
              if (originalError === undefined) originalError = error;
            } finally {
              // Credential cancellation can settle logically before native fetch cleanup.
              await actualWork;
            }
            if (originalError !== undefined) throw originalError;
            if (!generation) throw new KernelFault('unavailable');
            return generation;
          },
          {
            ...(generateOptions.signal ? { signal: generateOptions.signal } : {}),
            timeoutMs: 180000,
          },
        );
      },
    },
    async close() {
      if (privateBroker) {
        privateBroker.dispose();
        await privateBroker.drainUses();
        await privateBroker.drainWrites();
      }
    },
  };
}
