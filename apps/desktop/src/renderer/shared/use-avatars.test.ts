import { describe, expect, it } from 'vitest';

import type { AvatarPackDescriptor, AvatarPackManifest } from '@pet/contracts';

import { fallbackPack, isBuiltinSvgFigure } from './use-avatars.js';

const manifest = {
  id: 'dafeiyu',
  name: '大肥鱼',
  renderer: 'sprite',
} as unknown as AvatarPackManifest;

function pack(id: string, origin: AvatarPackDescriptor['origin']): AvatarPackDescriptor {
  return {
    origin,
    manifest: { ...manifest, id },
    assetUrls: {},
    previewUrl: null,
  };
}

describe('选中包缺失时的回退', () => {
  it('优先退到内置 minimal，而不是随便一个包', () => {
    const packs = [pack('round', 'builtin'), pack('minimal', 'builtin'), pack('my-fish', 'user')];
    expect(fallbackPack(packs)?.manifest.id).toBe('minimal');
  });

  it('没有 minimal 时退到任意内置包，最后才是用户包', () => {
    expect(fallbackPack([pack('round', 'builtin'), pack('my-fish', 'user')])?.manifest.id).toBe(
      'round',
    );
    expect(fallbackPack([pack('my-fish', 'user')])?.manifest.id).toBe('my-fish');
  });

  it('目录为空时没有可回退的包', () => {
    expect(fallbackPack([])).toBeNull();
  });

  it('内置 SVG 形态认得出，自定义包不会被误认', () => {
    expect(isBuiltinSvgFigure('minimal')).toBe(true);
    expect(isBuiltinSvgFigure('round')).toBe(true);
    expect(isBuiltinSvgFigure('dafeiyu')).toBe(false);
    expect(isBuiltinSvgFigure('my-fish')).toBe(false);
  });
});
