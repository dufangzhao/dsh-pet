import { describe, expect, it } from 'vitest';

import {
  ATTACHMENT_FILE_MAX_BYTES,
  ATTACHMENT_IMAGE_MAX_BYTES,
  ATTACHMENT_MAX_FILES,
  ATTACHMENT_NAME_MAX,
  ATTACHMENT_TOTAL_MAX_BYTES,
  attachmentKind,
  attachmentTotalBytes,
  imageUnsupportedWarning,
  shouldWarnImageUnsupported,
  validateAttachment,
} from './attachment-rules.js';

const file = (name: string, mediaType: string, sizeBytes: number) => ({
  name,
  mediaType,
  sizeBytes,
});

describe('附件边界与服务端同一套上限', () => {
  it('常量与契约一致：4 个、8 MiB 图、32 MiB 单文件与单次总量', () => {
    expect(ATTACHMENT_MAX_FILES).toBe(4);
    expect(ATTACHMENT_IMAGE_MAX_BYTES).toBe(8 * 1024 * 1024);
    expect(ATTACHMENT_FILE_MAX_BYTES).toBe(32 * 1024 * 1024);
    expect(ATTACHMENT_TOTAL_MAX_BYTES).toBe(32 * 1024 * 1024);
    expect(ATTACHMENT_NAME_MAX).toBe(240);
  });

  it('数量超限直接拒绝，并说明真实上限', () => {
    const existing = [1, 2, 3, 4].map((index) => ({ sizeBytes: 10 * index }));
    expect(validateAttachment(file('五.txt', 'text/plain', 10), existing)).toEqual({
      code: 'too-many',
      message: '单次最多附加 4 个文件。',
    });
  });

  it('文件名长度、空文件与非图片 MIME 都按真实原因拒绝', () => {
    expect(validateAttachment(file('a'.repeat(241), 'text/plain', 10), [])?.code).toBe(
      'name-too-long',
    );
    expect(validateAttachment(file('a.txt', 'text/plain', 0), [])?.code).toBe('empty-file');
    expect(validateAttachment(file('图.bmp', 'image/bmp', 10), [])?.code).toBe('unsupported-image');
    expect(attachmentKind('image/png')).toBe('image');
    expect(attachmentKind('image/svg+xml')).toBe('file');
  });

  it('单图与单文件分别按自己的上限判断，总大小另算', () => {
    expect(
      validateAttachment(file('大图.png', 'image/png', ATTACHMENT_IMAGE_MAX_BYTES + 1), [])?.code,
    ).toBe('image-too-large');
    expect(
      validateAttachment(file('视频.bin', 'application/octet-stream', 1), [
        { sizeBytes: ATTACHMENT_TOTAL_MAX_BYTES },
      ])?.code,
    ).toBe('total-too-large');
    expect(
      validateAttachment(file('a.bin', 'application/octet-stream', ATTACHMENT_FILE_MAX_BYTES), [
        { sizeBytes: 1 },
      ])?.code,
    ).toBe('total-too-large');
    expect(
      validateAttachment(file('刚好.png', 'image/png', ATTACHMENT_IMAGE_MAX_BYTES), []),
    ).toBeNull();
    expect(attachmentTotalBytes([{ sizeBytes: 2 }, { sizeBytes: 3 }])).toBe(5);
  });

  it('图片提示只在真的有图且模型不支持时出现，并说清后果', () => {
    expect(shouldWarnImageUnsupported(true, false)).toBe(true);
    expect(shouldWarnImageUnsupported(true, true)).toBe(false);
    expect(shouldWarnImageUnsupported(false, false)).toBe(false);
    expect(imageUnsupportedWarning('deepseek-chat')).toContain('不支持图片输入');
    expect(imageUnsupportedWarning('deepseek-chat')).toContain('deepseek-chat');
    expect(imageUnsupportedWarning('deepseek-chat')).toContain(
      '可在设置台「模型网关」切换支持图片的模型。',
    );
    expect(imageUnsupportedWarning('deepseek-chat')).not.toContain('右键菜单');
  });
});
