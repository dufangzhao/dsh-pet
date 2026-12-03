/**
 * 附件边界：数量、名字长度、单图/单文件/单次总大小与 MIME 归类。
 *
 * 常量直接引用 @pet/contracts，和服务端同一套上限；渲染层不另立一份数字。
 * 校验集中在添加附件的边界，内部只处理已经合法的条目。
 */
import {
  COMPANION_MATERIAL_FILE_MAX_BYTES,
  COMPANION_MATERIAL_IMAGE_MAX_BYTES,
  COMPANION_MATERIAL_IMAGE_TYPES,
  COMPANION_MATERIAL_INPUT_MAX_BYTES,
  COMPANION_MATERIAL_MAX_PARTS,
} from '@pet/contracts';

import { sizeLabel } from './companion-state.js';

export const ATTACHMENT_MAX_FILES = COMPANION_MATERIAL_MAX_PARTS;
export const ATTACHMENT_IMAGE_MAX_BYTES = COMPANION_MATERIAL_IMAGE_MAX_BYTES;
export const ATTACHMENT_FILE_MAX_BYTES = COMPANION_MATERIAL_FILE_MAX_BYTES;
export const ATTACHMENT_TOTAL_MAX_BYTES = COMPANION_MATERIAL_INPUT_MAX_BYTES;
/** 与服务端 CompanionMaterialRef 的名字上限一致。 */
export const ATTACHMENT_NAME_MAX = 240;

export type AttachmentKind = 'image' | 'file';

export type AttachmentRejectionCode =
  | 'too-many'
  | 'name-too-long'
  | 'empty-file'
  | 'unsupported-image'
  | 'image-too-large'
  | 'file-too-large'
  | 'total-too-large';

export interface AttachmentRejection {
  readonly code: AttachmentRejectionCode;
  /** 直接给用户看的一句中文；不是内部错误码。 */
  readonly message: string;
}

export interface AttachmentCandidate {
  readonly name: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
}

export function attachmentKind(mediaType: string): AttachmentKind {
  return COMPANION_MATERIAL_IMAGE_TYPES.some((type) => type === mediaType) ? 'image' : 'file';
}

function unsupportedImage(mediaType: string): boolean {
  return mediaType.startsWith('image/') && attachmentKind(mediaType) !== 'image';
}

/**
 * 校验一个待添加附件；`existing` 用来算数量与总大小。
 *
 * 返回第一条不满足的规则，消息里带真实上限，不吞掉原因。
 */
export function validateAttachment(
  candidate: AttachmentCandidate,
  existing: readonly Pick<AttachmentCandidate, 'sizeBytes'>[],
): AttachmentRejection | null {
  if (candidate.name.length === 0 || candidate.name.length > ATTACHMENT_NAME_MAX)
    return {
      code: 'name-too-long',
      message: `文件名不能超过 ${ATTACHMENT_NAME_MAX} 个字符，未添加。`,
    };
  if (existing.length + 1 > ATTACHMENT_MAX_FILES)
    return { code: 'too-many', message: `单次最多附加 ${ATTACHMENT_MAX_FILES} 个文件。` };
  if (candidate.sizeBytes <= 0) return { code: 'empty-file', message: '空文件不能作为附件。' };
  if (unsupportedImage(candidate.mediaType))
    return {
      code: 'unsupported-image',
      message: '只支持 JPEG、PNG、WebP、GIF 图片。',
    };
  if (attachmentKind(candidate.mediaType) === 'image') {
    if (candidate.sizeBytes > ATTACHMENT_IMAGE_MAX_BYTES)
      return {
        code: 'image-too-large',
        message: `单张图片不能超过 ${sizeLabel(ATTACHMENT_IMAGE_MAX_BYTES)}，未添加。`,
      };
  } else if (candidate.sizeBytes > ATTACHMENT_FILE_MAX_BYTES) {
    return {
      code: 'file-too-large',
      message: `单个文件不能超过 ${sizeLabel(ATTACHMENT_FILE_MAX_BYTES)}，未添加。`,
    };
  }
  const total = existing.reduce((sum, item) => sum + item.sizeBytes, 0) + candidate.sizeBytes;
  if (total > ATTACHMENT_TOTAL_MAX_BYTES)
    return {
      code: 'total-too-large',
      message: `单次附件总大小不能超过 ${sizeLabel(ATTACHMENT_TOTAL_MAX_BYTES)}。`,
    };
  return null;
}

export function attachmentTotalBytes(
  items: readonly Pick<AttachmentCandidate, 'sizeBytes'>[],
): number {
  return items.reduce((sum, item) => sum + item.sizeBytes, 0);
}

/** 当前模型读不到图片时，把后果说清楚：图片不会被模型读取，而不是假装它看见了。 */
export function imageUnsupportedWarning(modelLabel: string): string {
  return `当前模型（${modelLabel}）不支持图片输入，图片不会被模型读取。可在设置台「模型网关」切换支持图片的模型。`;
}

/** 只有真的附了图片、且模型明确不支持时才提示。 */
export function shouldWarnImageUnsupported(hasImages: boolean, supportsImages: boolean): boolean {
  return hasImages && !supportsImages;
}
