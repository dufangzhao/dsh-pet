import type { AvatarPackDescriptor, DesktopPresentationPreferences } from '@pet/contracts';

const AVATAR_SIZE_PX = { small: 120, normal: 152, large: 176 };

export function footInsetDip(
  next: Pick<DesktopPresentationPreferences, 'figure' | 'size'>,
  packs: readonly AvatarPackDescriptor[],
): number {
  const sizePx = AVATAR_SIZE_PX[next.size];
  const pack = packs.find(({ manifest }) => manifest.id === next.figure)?.manifest;
  if (!pack || pack.renderer === 'svg') return Math.round(sizePx * 0.06);

  const { width, height } = pack.canvas;
  const renderedHeight = width > 0 ? (sizePx * height) / width : sizePx;
  return Math.round(renderedHeight * Math.max(0, 1 - pack.anchors.footBaselineY));
}
