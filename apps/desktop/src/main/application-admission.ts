import admission from './builtin-admission.json' with { type: 'json' };
import type { DiscoveredPlugin } from '@pet/host-kernel';
const records: Readonly<Record<string, { files: readonly unknown[] }>> = admission.plugins;
export function admittedApplicationSource(candidate: DiscoveredPlugin): boolean {
  const expected = records[candidate.manifest.id];
  return (
    candidate.origin === 'builtin' &&
    !!expected &&
    JSON.stringify(expected.files) === JSON.stringify(candidate.files)
  );
}
