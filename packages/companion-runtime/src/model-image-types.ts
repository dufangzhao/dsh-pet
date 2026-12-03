import type {
  COMPANION_MATERIAL_IMAGE_TYPES,
  CompanionImageCatalog,
  KernelError,
} from '@pet/contracts';

export const MODEL_IMAGE_CAPABILITY = 'companion.model.image@1';

export interface ImageGenerationRequest {
  readonly prompt: string;
  readonly modelId?: string;
  readonly size?: string;
  readonly count?: number;
}

/** Host-private image bytes. The calling tool owns any workspace write. */
export interface ImageGenerationOutput {
  readonly mediaType: (typeof COMPANION_MATERIAL_IMAGE_TYPES)[number];
  readonly bytes: Uint8Array;
}

export type ImageGenerationResult =
  | {
      readonly ok: true;
      readonly value: {
        readonly modelId: string;
        readonly images: readonly ImageGenerationOutput[];
      };
    }
  | { readonly ok: false; readonly error: KernelError; readonly reason?: string };

export interface ImageModelProvider {
  catalog(signal?: AbortSignal): Promise<CompanionImageCatalog>;
  generate(request: ImageGenerationRequest, signal?: AbortSignal): Promise<ImageGenerationResult>;
}
