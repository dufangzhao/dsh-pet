/**
 * Three-tier skill discovery with a strict filesystem boundary.
 *
 * Priority is `workspace > user > builtin`, and inside a workspace
 * `.agents/skills` wins over the legacy `.dsh/skills` fallback. Workspace roots
 * are resolved one segment at a time, so a junction below the workspace root can
 * never become a scan boundary. Every skill folder and `SKILL.md` is checked
 * with `lstat` and `realpath`, and `SKILL.md` is read through a `FileHandle`
 * after those checks.
 */

import { createHash } from 'node:crypto';
import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { SKILL_NAME_PATTERN, type SkillSourceTier } from '@pet/contracts';
import { readFileWithin, type BoundedReadFailure } from './bounded-read.js';
import { SKILL_FILE_MAX_BYTES, parseSkillFile } from './frontmatter.js';
import { isPathInside, isSamePath } from './paths.js';

export { isPathInside } from './paths.js';

export interface SkillRoots {
  readonly workspaceRoot?: string;
  readonly userSkillsDir?: string;
  readonly builtinSkillsDir?: string;
}

export interface DiscoveredSkill {
  readonly name: string;
  readonly description: string;
  readonly sourceTier: SkillSourceTier;
  readonly valid: boolean;
  readonly license?: string;
  readonly compatibility?: string;
  readonly error?: string;
  /** Resolved directory used for on-demand resource reads; absent when invalid. */
  readonly directory?: string;
  /** Markdown body after the frontmatter; absent when invalid. */
  readonly body?: string;
}

type RootCandidate =
  | {
      readonly kind: 'workspace';
      readonly workspaceRoot: string;
      readonly segments: readonly string[];
      readonly tier: SkillSourceTier;
    }
  | { readonly kind: 'direct'; readonly directory: string; readonly tier: SkillSourceTier };

function candidateRoots(roots: SkillRoots): readonly RootCandidate[] {
  const candidates: RootCandidate[] = [];
  const workspaceRoot = roots.workspaceRoot;
  if (workspaceRoot !== undefined && workspaceRoot.length > 0) {
    candidates.push({
      kind: 'workspace',
      workspaceRoot,
      segments: ['.agents', 'skills'],
      tier: 'workspace',
    });
    candidates.push({
      kind: 'workspace',
      workspaceRoot,
      segments: ['.dsh', 'skills'],
      tier: 'workspace',
    });
  }
  if (roots.userSkillsDir !== undefined && roots.userSkillsDir.length > 0) {
    candidates.push({ kind: 'direct', directory: roots.userSkillsDir, tier: 'user' });
  }
  if (roots.builtinSkillsDir !== undefined && roots.builtinSkillsDir.length > 0) {
    candidates.push({ kind: 'direct', directory: roots.builtinSkillsDir, tier: 'builtin' });
  }
  return candidates;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function isMissing(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function isUnreadable(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'EACCES' || code === 'EPERM' || code === 'ELOOP' || code === 'ENAMETOOLONG';
}

function describeError(error: unknown): string {
  const message =
    error instanceof Error && error.message.length > 0
      ? error.message
      : 'SKILL.md could not be read';
  return message.slice(0, 512);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/** Stable identifier for a folder whose name is not a legal skill name. */
function fallbackName(folder: string): string {
  if (SKILL_NAME_PATTERN.test(folder)) return folder;
  const slug = folder
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const digest = createHash('sha256').update(folder).digest('hex').slice(0, 8);
  return `${slug.length === 0 ? 'skill' : slug}-${digest}`;
}

async function resolvedRoot(candidate: string): Promise<string | null> {
  const root = path.resolve(candidate);
  try {
    const info = await lstat(root);
    if (!info.isDirectory() && !info.isSymbolicLink()) return null;
    const resolved = await realpath(root);
    return (await lstat(resolved)).isDirectory() ? resolved : null;
  } catch (error) {
    if (isMissing(error) || isUnreadable(error)) return null;
    throw error;
  }
}

/**
 * Resolves a workspace skill root one segment at a time.
 *
 * The workspace root itself goes through `realpath`, because users legitimately
 * pick linked folders. `.agents` / `.dsh` and their `skills` child must be real
 * directories: a junction or symlink at either level would let a workspace skill
 * read files from outside the workspace, so the whole candidate is rejected
 * instead of being accepted as a new boundary.
 */
async function resolveWorkspaceRoot(
  workspaceRoot: string,
  segments: readonly string[],
): Promise<string | null> {
  let resolvedRoot: string;
  try {
    resolvedRoot = await realpath(path.resolve(workspaceRoot));
  } catch (error) {
    if (isMissing(error) || isUnreadable(error)) return null;
    throw error;
  }
  try {
    if (!(await lstat(resolvedRoot)).isDirectory()) return null;
  } catch (error) {
    if (isMissing(error) || isUnreadable(error)) return null;
    throw error;
  }

  let current = resolvedRoot;
  for (const segment of segments) {
    const next = path.join(current, segment);
    let info;
    try {
      info = await lstat(next);
    } catch (error) {
      if (isMissing(error) || isUnreadable(error)) return null;
      throw error;
    }
    if (info.isSymbolicLink() || !info.isDirectory()) return null;

    let resolved: string;
    try {
      resolved = await realpath(next);
    } catch (error) {
      if (isMissing(error) || isUnreadable(error)) return null;
      throw error;
    }
    // A junction also resolves to another directory; anything but the expected
    // canonical segment is a link and must never become a scan boundary.
    if (!isSamePath(resolved, next)) return null;
    if (!isPathInside(resolvedRoot, resolved) || !isPathInside(current, resolved)) return null;
    current = resolved;
  }
  return current;
}

function invalidSkill(name: string, sourceTier: SkillSourceTier, error: string): DiscoveredSkill {
  return { name, description: '', sourceTier, valid: false, error };
}

function skillFileError(failure: BoundedReadFailure): string {
  switch (failure.code) {
    case 'missing':
      return 'Missing SKILL.md';
    case 'link':
      return 'SKILL.md must not be a symbolic link';
    case 'not-file':
      return 'SKILL.md must be a regular file';
    case 'too-large':
      return `SKILL.md must not exceed ${SKILL_FILE_MAX_BYTES} bytes`;
    case 'escape':
      return 'SKILL.md escapes its skill directory';
    case 'replaced':
      return 'SKILL.md changed while it was being opened';
    case 'utf8':
      return 'SKILL.md must be valid UTF-8';
    case 'read':
      return failure.message ?? 'SKILL.md could not be read';
  }
}

async function inspectSkill(
  root: string,
  folder: string,
  sourceTier: SkillSourceTier,
): Promise<DiscoveredSkill | null> {
  const name = fallbackName(folder);
  const candidate = path.join(root, folder);

  let directoryInfo;
  try {
    directoryInfo = await lstat(candidate);
  } catch (error) {
    return isMissing(error) ? null : invalidSkill(name, sourceTier, describeError(error));
  }
  if (directoryInfo.isSymbolicLink()) {
    return invalidSkill(name, sourceTier, 'Skill directory must not be a symbolic link');
  }
  if (!directoryInfo.isDirectory()) return null;

  let directory: string;
  try {
    directory = await realpath(candidate);
  } catch (error) {
    return invalidSkill(name, sourceTier, describeError(error));
  }
  if (!isPathInside(root, directory)) {
    return invalidSkill(name, sourceTier, 'Skill directory escapes its skills root');
  }

  const read = await readFileWithin(directory, ['SKILL.md'], {
    maxFileBytes: SKILL_FILE_MAX_BYTES,
    maxBytes: SKILL_FILE_MAX_BYTES,
  });
  if (!read.ok) return invalidSkill(name, sourceTier, skillFileError(read));

  const parsed = parseSkillFile(read.bytes, folder);
  if (!parsed.ok) return invalidSkill(name, sourceTier, parsed.error);

  const { frontmatter, body } = parsed.document;
  return {
    name: frontmatter.name,
    description: frontmatter.description,
    sourceTier,
    valid: true,
    ...(frontmatter.license === undefined ? {} : { license: frontmatter.license }),
    ...(frontmatter.compatibility === undefined
      ? {}
      : { compatibility: frontmatter.compatibility }),
    directory,
    body,
  };
}

async function scanRoot(candidate: RootCandidate): Promise<readonly DiscoveredSkill[]> {
  const root =
    candidate.kind === 'workspace'
      ? await resolveWorkspaceRoot(candidate.workspaceRoot, candidate.segments)
      : await resolvedRoot(candidate.directory);
  if (root === null) return [];

  let folders: string[];
  try {
    folders = await readdir(root);
  } catch (error) {
    if (isMissing(error) || isUnreadable(error)) return [];
    throw error;
  }

  const skills: DiscoveredSkill[] = [];
  for (const folder of folders.sort(compareText)) {
    const skill = await inspectSkill(root, folder, candidate.tier);
    if (skill !== null) skills.push(skill);
  }
  return skills;
}

/**
 * Scans every configured tier. Missing or unreadable roots are skipped, while
 * malformed skill folders stay visible as `valid: false` entries.
 */
export async function scanSkills(roots: SkillRoots): Promise<readonly DiscoveredSkill[]> {
  const discovered: DiscoveredSkill[] = [];
  for (const candidate of candidateRoots(roots)) {
    discovered.push(...(await scanRoot(candidate)));
  }

  const seen = new Set<string>();
  return discovered.filter((skill) => {
    const key = `${skill.sourceTier}:${skill.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
