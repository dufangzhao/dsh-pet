import path from 'node:path';

export function readSplitUserDataDir(argv: readonly string[]): string | undefined {
  for (const [index, arg] of argv.entries()) {
    if (arg !== '--user-data-dir') continue;
    const dir = argv[index + 1];
    if (dir && !dir.startsWith('-')) return dir;
  }
  return undefined;
}

export function resolveDevUserDataDir(argv: readonly string[], here: string): string | null {
  const demoFlag = '--demo-acceptance=';
  const demo = argv.find((arg) => arg.startsWith(demoFlag))?.slice(demoFlag.length);
  const cache = path.resolve(here, '../../../../.cache');
  if (demo !== undefined) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(demo)) throw new Error('Invalid acceptance profile');
    return path.join(cache, `pet-demo-acceptance-${demo}`);
  }
  if (argv.some((arg) => /^--user-data-dir=.+/.test(arg)) || readSplitUserDataDir(argv))
    return null;
  return path.join(cache, 'pet-prototype-profile');
}
