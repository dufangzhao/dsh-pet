import {
  COMPANION_MATERIAL_IMAGE_MAX_BYTES,
  makeError,
  type KernelErrorCode,
} from '@pet/contracts';
import type {
  ImageGenerationOutput,
  ImageGenerationResult,
  ImageModelProvider,
} from '@pet/companion-runtime';
import { KernelFault, SecretRedactor } from '@pet/host-kernel';
import { responseObject } from './catalog.js';
import {
  magpieAuthorization,
  readMagpieImageFeed,
  readMagpieResponse,
  type MagpieGatewayOptions,
} from './local-gateway.js';

const maxImages = 4;
const maxEncodedImageBytes = 4 * Math.ceil(COMPANION_MATERIAL_IMAGE_MAX_BYTES / 3);
const responseOverheadBytes = 64 * 1024;
const generationTimeoutMs = 120_000;

export interface MagpieImageProviderOptions extends MagpieGatewayOptions {
  readonly redactor?: Pick<SecretRedactor, 'containsBytes'>;
}

function failure(code: KernelErrorCode): ImageGenerationResult {
  return { ok: false, error: makeError(code) };
}

function sniffImage(bytes: Buffer): ImageGenerationOutput['mediaType'] | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP')
    return 'image/webp';
  return undefined;
}

function decodeImage(item: unknown): ImageGenerationOutput {
  const row = responseObject(item);
  const encoded = row?.['b64_json'];
  if (typeof encoded !== 'string' || !encoded) throw new KernelFault('unavailable');
  if (encoded.length > maxEncodedImageBytes) throw new KernelFault('quota-exceeded');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.byteLength > COMPANION_MATERIAL_IMAGE_MAX_BYTES)
    throw new KernelFault('quota-exceeded');
  const mediaType = sniffImage(bytes);
  const declaredType = row?.['mime_type'];
  if (
    !mediaType ||
    bytes.toString('base64') !== encoded ||
    (declaredType !== undefined && declaredType !== mediaType)
  )
    throw new KernelFault('unavailable');
  return { mediaType, bytes };
}

/** The host selects the endpoint and supplies any credential before exposing this private port. */
export function createMagpieImageProvider({
  redactor,
  ...gateway
}: MagpieImageProviderOptions = {}): ImageModelProvider {
  return {
    async catalog(signal) {
      return (await readMagpieImageFeed(gateway, signal)).catalog;
    },
    async generate(request, signal) {
      const { baseUrl, catalog } = await readMagpieImageFeed(gateway, signal);
      if (signal?.aborted) return failure('cancelled');
      if (!baseUrl || !catalog.defaultModelId) {
        return {
          ok: false,
          error: makeError('not-ready'),
          reason: '请先在 Magpie 中配置可用的图像生成模型',
        };
      }
      const modelId = request.modelId ?? catalog.defaultModelId;
      const count = request.count ?? 1;
      if (
        !catalog.models.some(({ id }) => id === modelId) ||
        !request.prompt.trim() ||
        !Number.isInteger(count) ||
        count < 1 ||
        count > maxImages
      )
        return failure('invalid-input');

      const deadline = AbortSignal.timeout(generationTimeoutMs);
      const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const fetchImpl = gateway.fetchImpl ?? fetch;
      try {
        const response = await fetchImpl(`${baseUrl}/images/generations`, {
          method: 'POST',
          signal: requestSignal,
          redirect: 'manual',
          headers: {
            ...magpieAuthorization(baseUrl, gateway.apiKey),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: modelId,
            prompt: request.prompt,
            n: count,
            size: request.size,
            response_format: 'b64_json',
          }),
        });
        if (!response.ok) {
          await response.body?.cancel();
          if (response.status === 401 || response.status === 403) return failure('auth-failed');
          if (response.status === 429) return failure('rate-limited');
          return failure('unavailable');
        }
        const limit = count * maxEncodedImageBytes + responseOverheadBytes;
        const data = responseObject(await readMagpieResponse(response, limit))?.['data'];
        requestSignal.throwIfAborted();
        if (!Array.isArray(data) || data.length !== count) return failure('unavailable');
        const gatewayRedactor = new SecretRedactor();
        if (gateway.apiKey) gatewayRedactor.add(gateway.apiKey);
        const images = data.map(decodeImage);
        if (
          images.some(
            ({ bytes }) => gatewayRedactor.containsBytes(bytes) || redactor?.containsBytes(bytes),
          )
        )
          return failure('permission-denied');
        return { ok: true, value: { modelId, images } };
      } catch (error) {
        if (signal?.aborted) return failure('cancelled');
        if (deadline.aborted) return failure('timeout');
        return failure(error instanceof KernelFault ? error.error.code : 'network');
      }
    },
  };
}
