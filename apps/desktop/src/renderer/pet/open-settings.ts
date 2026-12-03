/** 设置台入口的统一封装：没有 launcher、抛错、或回执失败都只是一句 false。 */
import type { SettingsLauncherOpenRequest } from '@pet/contracts';

export async function openPetSettings(request?: SettingsLauncherOpenRequest): Promise<boolean> {
  const launcher = typeof window === 'undefined' ? undefined : window.petSettings;
  if (launcher === undefined) return false;
  try {
    const result = await (request === undefined ? launcher.open() : launcher.open(request));
    return result.ok;
  } catch {
    return false;
  }
}
