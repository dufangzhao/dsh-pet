import { readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { QQ_ONEBOT_PLUGIN_ID } from '@pet/contracts';
import { validateManifest } from '@pet/contracts/validation';
import { KernelFault } from '@pet/host-kernel';

/** Resolve in the same dependency tree as the daemon's imported factories, without executing them. */
export async function sourcePackage(
  specifier: '@pet/qq-onebot' | '@pet/qq-official' | '@pet/local-agent-link',
) {
  const installed = createRequire(createRequire(import.meta.url).resolve('@pet/local-host'));
  const directory = await realpath(path.resolve(path.dirname(installed.resolve(specifier)), '..'));
  const manifest = validateManifest(
    JSON.parse(await readFile(path.join(directory, 'plugin.json'), 'utf8')) as unknown,
  );
  if (!manifest.ok) throw new KernelFault('invalid-input');
  return { directory, manifest: manifest.value, preset: 'deny' as const };
}

/** A stopped host can offer setup only when its installed source matches this platform. */
export async function hasOneBotSource(): Promise<boolean> {
  try {
    const { manifest } = await sourcePackage('@pet/qq-onebot');
    return (
      manifest.id === QQ_ONEBOT_PLUGIN_ID &&
      manifest.platforms.some((platform) => platform === `${process.platform}-${process.arch}`)
    );
  } catch {
    return false;
  }
}
