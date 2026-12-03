/**
 * Strict path containment shared by discovery and reads.
 *
 * `target` must be a descendant of `root`, never the root itself, so a skills
 * root can never be treated as the boundary for its own parent.
 */

import path from 'node:path';

export function isPathInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative.length > 0 &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/** Windows compares paths case-insensitively, so canonical checks normalize there. */
export function isSamePath(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}
