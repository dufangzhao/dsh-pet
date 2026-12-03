import path from 'node:path';
import { expect, it } from 'vitest';
import { readSplitUserDataDir, resolveDevUserDataDir } from './dev-user-data-dir.js';

const root = path.resolve('workspace');
const here = path.join(root, 'apps/desktop/dist/main');

it.each([{ argv: ['--user-data-dir=foo'] }, { argv: ['--user-data-dir', 'foo'] }])(
  'preserves an explicitly selected profile ($argv)',
  ({ argv }) => {
    expect(resolveDevUserDataDir(argv, here)).toBeNull();
  },
);

it('preserves the split path for Electron versions that require an equals switch', () => {
  expect(readSplitUserDataDir(['--user-data-dir', 'path with spaces'])).toBe('path with spaces');
});

it('uses the named acceptance profile ahead of an explicit user-data-dir', () => {
  expect(resolveDevUserDataDir(['--user-data-dir=foo', '--demo-acceptance=bar'], here)).toBe(
    path.join(root, '.cache', 'pet-demo-acceptance-bar'),
  );
  expect(() => resolveDevUserDataDir(['--demo-acceptance=../bar'], here)).toThrow(
    'Invalid acceptance profile',
  );
});

it.each([{ argv: [] }, { argv: ['--user-data-dir=', '--user-data-dir', '--show-settings'] }])(
  'uses the prototype profile when no explicit path is given',
  ({ argv }) => {
    expect(resolveDevUserDataDir(argv, here)).toBe(
      path.join(root, '.cache', 'pet-prototype-profile'),
    );
  },
);
