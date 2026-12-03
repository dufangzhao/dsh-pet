import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonObject, JsonValue } from '@pet/contracts';
import { jsonPreflight, validateManifest } from '@pet/contracts/validation';
import type { PluginContext, PluginTask } from '@pet/plugin-sdk';
import {
  SKILL_FILE_MAX_BYTES,
  SKILL_READ_CHUNK_MAX_BYTES,
  SKILL_READ_TOOL_SCHEMA,
  SkillFilesystemRegistry,
  createSkillFilesystemPlugin,
  parseSkillFile,
  parseSkillFrontmatter,
  type SkillReadResult,
} from './index.js';

const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'pet-skill-filesystem-')));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  }
});

function frontmatter(name: string, description: string): string {
  return `name: ${name}\ndescription: ${description}`;
}

function writeSkill(root: string, folder: string, yaml: string, body = '# Demo\n'): string {
  const directory = join(root, folder);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'SKILL.md'), `---\n${yaml}\n---\n\n${body}`);
  return directory;
}

function linkDirectory(target: string, link: string): boolean {
  try {
    symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS') return false;
    throw error;
  }
}

function linkFile(target: string, link: string): boolean {
  try {
    symlinkSync(target, link, 'file');
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS') return false;
    throw error;
  }
}

/**
 * Pages one read to the end, checking the wire budget, the host JSON preflight
 * and strict progress on every page. Returns the assembled text.
 */
async function pageThrough(
  label: string,
  read: (offset: number | undefined) => SkillReadResult | Promise<SkillReadResult>,
): Promise<string> {
  let assembled = '';
  let offset: number | undefined;
  for (let page = 0; page < 64; page += 1) {
    const start = offset ?? 0;
    const result = await read(offset);
    expect(result.ok, label).toBe(true);
    if (!result.ok) return '';
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8'), label).toBeLessThanOrEqual(
      SKILL_READ_CHUNK_MAX_BYTES,
    );
    expect(jsonPreflight({ ...result }).ok, label).toBe(true);
    assembled += result.text;
    if (!result.truncated) return assembled;
    expect(result.nextOffset, label).toBeGreaterThan(start);
    offset = result.nextOffset;
  }
  throw new Error(`${label} did not finish within 64 pages`);
}

describe('frontmatter', () => {
  it('keeps quoted single-line fields and returns only the Markdown body', () => {
    const result = parseSkillFrontmatter(
      [
        '---',
        'name: demo',
        'description: "Builds a desktop pet: quiet, useful."',
        "license: 'MIT'",
        "compatibility: 'Requires Node 26 or newer'",
        'metadata:',
        '  author: someone',
        '---',
        '',
        '# Demo',
        '',
        'Body text.',
      ].join('\n'),
      'demo',
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.frontmatter).toEqual({
      name: 'demo',
      description: 'Builds a desktop pet: quiet, useful.',
      license: 'MIT',
      compatibility: 'Requires Node 26 or newer',
    });
    expect(result.document.body.trim()).toBe('# Demo\n\nBody text.');
  });

  it('folds ">-" descriptions, preserves literal blocks and ignores nested metadata', () => {
    const folded = parseSkillFrontmatter(
      [
        '---',
        'name: demo',
        'description: >-',
        '  Builds a desktop pet',
        '  from one reference image.',
        'metadata:',
        '  author: someone',
        '  tags:',
        '    - avatar',
        'license: |',
        '  MIT',
        '---',
        '# Demo',
      ].join('\n'),
      'demo',
    );
    expect(folded.ok).toBe(true);
    if (folded.ok) {
      expect(folded.document.frontmatter.description).toBe(
        'Builds a desktop pet from one reference image.',
      );
      expect(folded.document.frontmatter.license).toBe('MIT');
    }

    const literal = parseSkillFrontmatter(
      [
        '---',
        'name: demo',
        'description: |-',
        '  First line',
        '  Second line',
        '---',
        '# Demo',
      ].join('\n'),
      'demo',
    );
    expect(literal.ok).toBe(true);
    if (literal.ok) {
      expect(literal.document.frontmatter.description).toBe('First line\nSecond line');
    }
  });

  it('accepts a folded description over multiple paragraphs', () => {
    const result = parseSkillFrontmatter(
      [
        '---',
        'name: demo',
        'description: >',
        '  First paragraph.',
        '',
        '  Second paragraph.',
        '---',
        '# Demo',
      ].join('\n'),
      'demo',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.document.frontmatter.description).toBe('First paragraph.\nSecond paragraph.');
    }
  });

  it('rejects malformed or unsafe frontmatter without throwing', () => {
    const cases: readonly { readonly label: string; readonly text: string }[] = [
      { label: 'missing name', text: '---\ndescription: Demo\n---\n# Demo' },
      { label: 'invalid name', text: '---\nname: Demo\ndescription: Demo\n---\n# Demo' },
      { label: 'folder mismatch', text: '---\nname: other\ndescription: Demo\n---\n# Demo' },
      { label: 'missing description', text: '---\nname: demo\n---\n# Demo' },
      {
        label: 'angle bracket in description',
        text: '---\nname: demo\ndescription: Uses <html> tags\n---\n# Demo',
      },
      {
        label: 'description too long',
        text: `---\nname: demo\ndescription: ${'a'.repeat(1025)}\n---\n# Demo`,
      },
      {
        label: 'license too long',
        text: `---\nname: demo\ndescription: Demo\nlicense: ${'a'.repeat(129)}\n---\n# Demo`,
      },
      {
        label: 'compatibility too long',
        text: `---\nname: demo\ndescription: Demo\ncompatibility: ${'a'.repeat(501)}\n---\n# Demo`,
      },
      { label: 'missing frontmatter', text: '# Demo' },
      { label: 'unclosed frontmatter', text: '---\nname: demo\ndescription: Demo\n' },
      { label: 'empty body', text: '---\nname: demo\ndescription: Demo\n---\n\n  \n' },
      {
        label: 'duplicate field',
        text: '---\nname: demo\nname: demo\ndescription: Demo\n---\n# Demo',
      },
      {
        label: 'unterminated quote',
        text: "---\nname: demo\ndescription: 'Demo\n---\n# Demo",
      },
    ];

    for (const testCase of cases) {
      const result = parseSkillFrontmatter(testCase.text, 'demo');
      expect(result.ok, testCase.label).toBe(false);
      if (!result.ok) expect(result.error.length, testCase.label).toBeGreaterThan(0);
    }
  });

  it('rejects files over 64 KiB and invalid UTF-8', () => {
    const oversized = Buffer.from(
      `---\nname: demo\ndescription: Demo\n---\n${'a'.repeat(SKILL_FILE_MAX_BYTES)}`,
    );
    expect(parseSkillFile(oversized, 'demo').ok).toBe(false);
    expect(parseSkillFile(Buffer.from([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0xfe]), 'demo').ok).toBe(
      false,
    );
    expect(parseSkillFile(Buffer.alloc(0), 'demo').ok).toBe(false);
  });
});

describe('skill discovery', () => {
  it('applies workspace .agents > .dsh > user > builtin priority', async () => {
    const workspaceRoot = temporaryDirectory();
    const userSkillsDir = temporaryDirectory();
    const builtinSkillsDir = temporaryDirectory();
    const agentsSkills = join(workspaceRoot, '.agents', 'skills');
    const dshSkills = join(workspaceRoot, '.dsh', 'skills');

    writeSkill(agentsSkills, 'alpha', frontmatter('alpha', 'from agents'));
    writeSkill(dshSkills, 'alpha', frontmatter('alpha', 'from dsh'));
    writeSkill(dshSkills, 'beta', frontmatter('beta', 'from dsh only'));
    writeSkill(userSkillsDir, 'alpha', frontmatter('alpha', 'from user'));
    writeSkill(userSkillsDir, 'gamma', frontmatter('gamma', 'from user only'));
    writeSkill(builtinSkillsDir, 'alpha', frontmatter('alpha', 'from builtin'));
    writeSkill(builtinSkillsDir, 'delta', frontmatter('delta', 'from builtin only'));

    const registry = new SkillFilesystemRegistry();
    const view = await registry.scan({ workspaceRoot, userSkillsDir, builtinSkillsDir });
    expect(view.revision).toBe(1);
    expect(view.skills.map(({ name, sourceTier }) => [name, sourceTier])).toEqual([
      ['alpha', 'workspace'],
      ['alpha', 'user'],
      ['alpha', 'builtin'],
      ['beta', 'workspace'],
      ['delta', 'builtin'],
      ['gamma', 'user'],
    ]);
    expect(registry.formatCatalogPrompt()).toContain('alpha (workspace): from agents');
    expect(registry.formatCatalogPrompt()).not.toContain('alpha (user)');
    expect(registry.formatCatalogPrompt()).not.toContain('alpha (builtin)');
    expect(registry.readSkillBody('alpha')).toMatchObject({ ok: true });
    expect(view.skills[0]).toMatchObject({
      name: 'alpha',
      description: 'from agents',
      sourceTier: 'workspace',
      valid: true,
      enabled: true,
    });
    expect(view.skills.find((skill) => skill.name === 'beta')?.sourceTier).toBe('workspace');
    expect(view.skills.find((skill) => skill.name === 'gamma')?.sourceTier).toBe('user');
    expect(view.skills.find((skill) => skill.name === 'delta')?.sourceTier).toBe('builtin');
  });

  it('skips missing roots quietly and ignores non-directory entries', async () => {
    const root = temporaryDirectory();
    writeSkill(root, 'demo', frontmatter('demo', 'Demo skill'));
    writeFileSync(join(root, 'notes.txt'), 'not a skill');

    const registry = new SkillFilesystemRegistry();
    const view = await registry.scan({
      workspaceRoot: join(root, 'missing-workspace'),
      userSkillsDir: join(root, 'missing-user'),
      builtinSkillsDir: root,
    });
    expect(view.skills.map((skill) => skill.name)).toEqual(['demo']);

    const empty = await registry.scan({
      workspaceRoot: join(root, 'missing-workspace'),
      userSkillsDir: join(root, 'missing-user'),
      builtinSkillsDir: join(root, 'missing-builtin'),
    });
    expect(empty.skills).toEqual([]);
    expect(empty.revision).toBe(2);
  });

  it('keeps malformed skills visible with a clear error', async () => {
    const root = temporaryDirectory();
    writeSkill(root, 'good', frontmatter('good', 'Good skill'));
    writeSkill(root, 'broken', 'name: other\ndescription: Broken skill');
    mkdirSync(join(root, 'empty-folder'));

    const registry = new SkillFilesystemRegistry();
    const view = await registry.scan({ builtinSkillsDir: root });
    expect(view.skills.map((skill) => skill.name)).toEqual(['broken', 'empty-folder', 'good']);

    const broken = view.skills.find((skill) => skill.name === 'broken');
    expect(broken?.valid).toBe(false);
    expect(broken?.error).toContain('folder name');
    expect(broken?.description).toBe('');

    const empty = view.skills.find((skill) => skill.name === 'empty-folder');
    expect(empty?.valid).toBe(false);
    expect(empty?.error).toBe('Missing SKILL.md');

    expect(view.skills.find((skill) => skill.name === 'good')?.valid).toBe(true);
  });

  it('rejects a symlinked skill directory', async (context) => {
    const root = temporaryDirectory();
    const outside = temporaryDirectory();
    const realSkill = writeSkill(outside, 'demo', frontmatter('demo', 'Outside skill'));
    if (!linkDirectory(realSkill, join(root, 'demo'))) {
      context.skip();
      return;
    }

    const registry = new SkillFilesystemRegistry();
    const view = await registry.scan({ builtinSkillsDir: root });
    const entry = view.skills.find((skill) => skill.name === 'demo');
    expect(entry?.valid).toBe(false);
    expect(entry?.error).toMatch(/symbolic link|escapes its skills root/);
  });

  it('rejects a symlinked SKILL.md', async (context) => {
    const root = temporaryDirectory();
    const outside = temporaryDirectory();
    const realSkill = writeSkill(outside, 'demo', frontmatter('demo', 'Outside skill'));
    const linkedSkill = join(root, 'demo');
    mkdirSync(linkedSkill, { recursive: true });
    if (!linkFile(join(realSkill, 'SKILL.md'), join(linkedSkill, 'SKILL.md'))) {
      context.skip();
      return;
    }

    const registry = new SkillFilesystemRegistry();
    const view = await registry.scan({ builtinSkillsDir: root });
    const entry = view.skills.find((skill) => skill.name === 'demo');
    expect(entry?.valid).toBe(false);
    expect(entry?.error).toContain('SKILL.md');
  });

  it('rejects a workspace .agents/skills junction pointing outside the workspace', async (context) => {
    const workspaceRoot = temporaryDirectory();
    const outside = temporaryDirectory();
    writeSkill(outside, 'external', frontmatter('external', 'Outside skill'));
    mkdirSync(join(workspaceRoot, '.agents'), { recursive: true });
    if (!linkDirectory(outside, join(workspaceRoot, '.agents', 'skills'))) {
      context.skip();
      return;
    }

    const registry = new SkillFilesystemRegistry();
    const view = await registry.scan({ workspaceRoot });
    expect(view.skills).toEqual([]);
    expect(registry.readSkillBody('external').ok).toBe(false);
  });

  it('rejects a workspace .agents junction instead of scanning through it', async (context) => {
    const workspaceRoot = temporaryDirectory();
    const outside = temporaryDirectory();
    writeSkill(outside, 'external', frontmatter('external', 'Outside skill'));
    if (!linkDirectory(outside, join(workspaceRoot, '.agents'))) {
      context.skip();
      return;
    }

    const registry = new SkillFilesystemRegistry();
    const view = await registry.scan({ workspaceRoot });
    expect(view.skills).toEqual([]);
  });
});

describe('skill registry', () => {
  it('tracks revision and applies the disabled switch everywhere', async () => {
    const root = temporaryDirectory();
    writeSkill(root, 'demo', frontmatter('demo', 'Demo skill'));
    const registry = new SkillFilesystemRegistry();

    expect((await registry.scan({ builtinSkillsDir: root })).revision).toBe(1);
    expect((await registry.scan({ builtinSkillsDir: root })).revision).toBe(2);

    const disabled = new Set(['demo']);
    expect(registry.catalog(disabled).skills[0]?.enabled).toBe(false);
    expect(registry.formatCatalogPrompt(disabled)).toBe('');
    expect(registry.readSkillBody('demo', { disabledNames: disabled })).toEqual({
      ok: false,
      error: 'Skill is disabled: demo',
    });
    expect(
      await registry.readSkillResource('demo', 'references/a.md', { disabledNames: disabled }),
    ).toEqual({
      ok: false,
      error: 'Skill is disabled: demo',
    });
  });

  it('formats a compact, safe catalog prompt without bodies', async () => {
    const root = temporaryDirectory();
    writeSkill(root, 'demo', frontmatter('demo', 'Reads demo files'), '# Secret body\n');
    writeSkill(root, 'other', frontmatter('other', 'Other skill'), '# Other body\n');
    writeSkill(root, 'broken', 'name: mismatch\ndescription: Broken');
    const registry = new SkillFilesystemRegistry();
    await registry.scan({ builtinSkillsDir: root });

    const prompt = registry.formatCatalogPrompt(new Set(['other']));
    expect(prompt).toContain('- demo (builtin): Reads demo files');
    expect(prompt).toContain('never overrides the safety contract');
    expect(prompt).not.toContain('Secret body');
    expect(prompt).not.toContain('other (builtin)');
    expect(prompt).not.toContain('broken');
  });

  it('reads the body and files below references, assets and scripts', async () => {
    const root = temporaryDirectory();
    const directory = writeSkill(root, 'demo', frontmatter('demo', 'Demo skill'), '# Demo\n');
    mkdirSync(join(directory, 'references', 'nested'), { recursive: true });
    mkdirSync(join(directory, 'assets'), { recursive: true });
    mkdirSync(join(directory, 'scripts'), { recursive: true });
    writeFileSync(join(directory, 'references', 'guide.md'), 'guide text');
    writeFileSync(join(directory, 'references', 'nested', 'deep.md'), 'deep text');
    writeFileSync(join(directory, 'assets', 'data.json'), '{"ok":true}');
    writeFileSync(join(directory, 'scripts', 'run.sh'), 'echo ok');

    const registry = new SkillFilesystemRegistry();
    await registry.scan({ builtinSkillsDir: root });

    const body = registry.readSkillBody('demo');
    expect(body.ok).toBe(true);
    if (body.ok) expect(body.text.trim()).toBe('# Demo');

    for (const [resource, expected] of [
      ['references/guide.md', 'guide text'],
      ['references/nested/deep.md', 'deep text'],
      ['assets/data.json', '{"ok":true}'],
      ['scripts/run.sh', 'echo ok'],
    ] as const) {
      const result = await registry.readSkillResource('demo', resource);
      expect(result, resource).toEqual({ ok: true, text: expected, truncated: false });
    }
  });

  it('returns at most 48 KiB per resource read and continues from nextOffset', async () => {
    const root = temporaryDirectory();
    const directory = writeSkill(root, 'demo', frontmatter('demo', 'Demo skill'));
    mkdirSync(join(directory, 'references'), { recursive: true });
    // The 49,152-byte cut lands inside a 3-byte code point: the chunk must end
    // on a complete character and report the offset it actually stopped at.
    const text = `start! ${'桌'.repeat(20_000)} end`;
    writeFileSync(join(directory, 'references', 'long.md'), text);

    const registry = new SkillFilesystemRegistry();
    await registry.scan({ builtinSkillsDir: root });

    let offset: number | undefined;
    let assembled = '';
    let chunks = 0;
    do {
      const result = await registry.readSkillResource(
        'demo',
        'references/long.md',
        offset === undefined ? undefined : { offset },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      chunks += 1;
      expect(Buffer.byteLength(result.text, 'utf8')).toBeLessThanOrEqual(
        SKILL_READ_CHUNK_MAX_BYTES,
      );
      expect(result.text).not.toContain('\uFFFD');
      if (chunks === 1) {
        expect(result.truncated).toBe(true);
        expect(jsonPreflight({ ...result }).ok).toBe(true);
      }
      assembled += result.text;
      offset = result.nextOffset;
    } while (offset !== undefined);

    expect(chunks).toBe(2);
    expect(assembled).toBe(text);
  });

  it('keeps pages inside the JSON budget when text needs escaping', async () => {
    const root = temporaryDirectory();
    const directory = writeSkill(root, 'demo', frontmatter('demo', 'Demo skill'));
    mkdirSync(join(directory, 'references'), { recursive: true });
    const registry = new SkillFilesystemRegistry();
    await registry.scan({ builtinSkillsDir: root });

    // Escaping grows text up to sixfold, so cutting by raw bytes alone can
    // exceed the 64 KiB host preflight and leave the caller without nextOffset.
    const escapes = [
      ['quote', '"'],
      ['backslash', '\\'],
      ['newline', '\n'],
      ['control', '\u0001'],
    ] as const;
    for (const [name, character] of escapes) {
      const text = character.repeat(48 * 1024);
      const resource = `references/${name}.md`;
      writeFileSync(join(directory, resource), text);
      const assembled = await pageThrough(name, (offset) =>
        registry.readSkillResource('demo', resource, offset === undefined ? undefined : { offset }),
      );
      expect(assembled, name).toBe(text);
    }
  });

  it('keeps escaped skill bodies inside the JSON budget', async () => {
    const body = `${'"'.repeat(50 * 1024)} end`;
    const root = temporaryDirectory();
    writeSkill(root, 'demo', frontmatter('demo', 'Demo skill'), body);
    const registry = new SkillFilesystemRegistry();
    await registry.scan({ builtinSkillsDir: root });

    const assembled = await pageThrough('body', (offset) =>
      registry.readSkillBody('demo', offset === undefined ? undefined : { offset }),
    );
    expect(assembled).toBe(`\n${body}`);
  });

  it('keeps a U+FEFF that starts a page', async () => {
    const root = temporaryDirectory();
    const directory = writeSkill(root, 'demo', frontmatter('demo', 'Demo skill'));
    mkdirSync(join(directory, 'references'), { recursive: true });
    const resource = join(directory, 'references', 'bom.md');
    writeFileSync(resource, 'a'.repeat(80 * 1024));
    const registry = new SkillFilesystemRegistry();
    await registry.scan({ builtinSkillsDir: root });

    const first = await registry.readSkillResource('demo', 'references/bom.md');
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const start = first.nextOffset;
    expect(start).toBeDefined();
    if (start === undefined) return;

    // Put the BOM exactly where the second page begins; a decoder that strips
    // it would silently lose a code point that is part of the file.
    writeFileSync(resource, `${'a'.repeat(start)}\uFEFF tail`);
    const second = await registry.readSkillResource('demo', 'references/bom.md', {
      offset: start,
    });
    expect(second).toEqual({ ok: true, text: '\uFEFF tail', truncated: false });
  });

  it('rejects a resource whose last code point is cut off', async () => {
    const root = temporaryDirectory();
    const directory = writeSkill(root, 'demo', frontmatter('demo', 'Demo skill'));
    mkdirSync(join(directory, 'references'), { recursive: true });
    // Trimming this tail into an empty page would repeat the same nextOffset.
    writeFileSync(
      join(directory, 'references', 'truncated.md'),
      Buffer.concat([Buffer.from('body'), Buffer.from([0xe4, 0xb8])]),
    );
    const registry = new SkillFilesystemRegistry();
    await registry.scan({ builtinSkillsDir: root });

    expect(await registry.readSkillResource('demo', 'references/truncated.md')).toEqual({
      ok: false,
      error: 'Resource must be valid UTF-8',
    });
  });

  it('continues a skill body over 48 KiB by byte offset', async () => {
    const body = `${'x'.repeat(50 * 1024)}\nend`;
    const root = temporaryDirectory();
    writeSkill(root, 'demo', frontmatter('demo', 'Demo skill'), body);

    const registry = new SkillFilesystemRegistry();
    await registry.scan({ builtinSkillsDir: root });

    const first = registry.readSkillBody('demo');
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.truncated).toBe(true);
    const nextOffset = first.nextOffset;
    expect(nextOffset).toBeGreaterThan(0);
    if (nextOffset === undefined) return;

    const second = registry.readSkillBody('demo', { offset: nextOffset });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.truncated).toBe(false);
    expect(first.text + second.text).toBe(`\n${body}`);
  });

  it('rejects traversal, absolute paths, backslashes and disallowed directories', async () => {
    const root = temporaryDirectory();
    const directory = writeSkill(root, 'demo', frontmatter('demo', 'Demo skill'));
    writeFileSync(join(directory, 'secret.md'), 'root secret');
    mkdirSync(join(directory, 'references'), { recursive: true });
    writeFileSync(join(directory, 'references', 'guide.md'), 'guide');

    const registry = new SkillFilesystemRegistry();
    await registry.scan({ builtinSkillsDir: root });

    const rejected = [
      '',
      '../secret.md',
      'references/../../secret.md',
      'references/../secret.md',
      '/etc/passwd',
      'C:\\Windows\\win.ini',
      '\\\\server\\share\\secret.md',
      'references\\..\\secret.md',
      'SKILL.md',
      'secret.md',
      'other/file.txt',
      'references',
      'references/',
      'references//guide.md',
      'references/./guide.md',
      'references/%2e%2e/secret.md',
    ];
    for (const resource of rejected) {
      const result = await registry.readSkillResource('demo', resource);
      expect(result.ok, resource).toBe(false);
    }
  });

  it('rejects oversized and non-UTF-8 resources', async () => {
    const root = temporaryDirectory();
    const directory = writeSkill(root, 'demo', frontmatter('demo', 'Demo skill'));
    mkdirSync(join(directory, 'references'), { recursive: true });
    writeFileSync(join(directory, 'references', 'big.md'), Buffer.alloc(128 * 1024 + 1));
    writeFileSync(join(directory, 'references', 'binary.bin'), Buffer.from([0xff, 0xfe]));
    const registry = new SkillFilesystemRegistry();
    await registry.scan({ builtinSkillsDir: root });

    expect((await registry.readSkillResource('demo', 'references/big.md')).ok).toBe(false);
    expect((await registry.readSkillResource('demo', 'references/binary.bin')).ok).toBe(false);
  });

  it('rejects a resource reached through a directory symlink', async (context) => {
    const root = temporaryDirectory();
    const directory = writeSkill(root, 'demo', frontmatter('demo', 'Demo skill'));
    const outside = temporaryDirectory();
    writeFileSync(join(outside, 'secret.md'), 'outside');
    mkdirSync(join(directory, 'references'), { recursive: true });
    if (!linkDirectory(outside, join(directory, 'references', 'linked'))) {
      context.skip();
      return;
    }

    const registry = new SkillFilesystemRegistry();
    await registry.scan({ builtinSkillsDir: root });
    const result = await registry.readSkillResource('demo', 'references/linked/secret.md');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/symbolic link|escapes/);
  });

  it('rejects a symlinked resource file', async (context) => {
    const root = temporaryDirectory();
    const directory = writeSkill(root, 'demo', frontmatter('demo', 'Demo skill'));
    const outside = temporaryDirectory();
    const outsideFile = join(outside, 'secret.md');
    writeFileSync(outsideFile, 'outside');
    mkdirSync(join(directory, 'references'), { recursive: true });
    if (!linkFile(outsideFile, join(directory, 'references', 'linked.md'))) {
      context.skip();
      return;
    }

    const registry = new SkillFilesystemRegistry();
    await registry.scan({ builtinSkillsDir: root });
    const result = await registry.readSkillResource('demo', 'references/linked.md');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('symbolic link');
  });

  it('reports unknown and invalid skills honestly', async () => {
    const root = temporaryDirectory();
    writeSkill(root, 'broken', 'name: mismatch\ndescription: Broken');
    const registry = new SkillFilesystemRegistry();
    await registry.scan({ builtinSkillsDir: root });

    expect(registry.readSkillBody('missing')).toEqual({
      ok: false,
      error: 'Unknown skill: missing',
    });
    expect(registry.readSkillBody('Bad_Name').ok).toBe(false);
    const broken = registry.readSkillBody('broken');
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.error).toContain('Skill is invalid');
    expect(await registry.readSkillResource('missing', 'references/a.md')).toEqual({
      ok: false,
      error: 'Unknown skill: missing',
    });
  });
});

describe('built-in pet-avatar-creator regression', () => {
  it('discovers, reads and serves the real repository skill', async () => {
    const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const registry = new SkillFilesystemRegistry();
    const view = await registry.scan({
      builtinSkillsDir: join(repositoryRoot, '.agents', 'skills'),
    });

    const skill = view.skills.find((entry) => entry.name === 'pet-avatar-creator');
    expect(skill).toMatchObject({ valid: true, sourceTier: 'builtin', enabled: true });
    expect(skill?.description).toContain('desktop pet');

    expect(registry.formatCatalogPrompt()).toContain('pet-avatar-creator');

    const body = registry.readSkillBody('pet-avatar-creator');
    expect(body.ok).toBe(true);
    if (body.ok) {
      expect(body.text).toContain('# 制作桌宠形象包');
      expect(body.text).toContain('references/puppet-rig.md');
    }

    const rig = await registry.readSkillResource('pet-avatar-creator', 'references/puppet-rig.md');
    expect(rig.ok).toBe(true);
    if (rig.ok) expect(rig.text).toContain('骨骼偶制作路线');

    const schema = await registry.readSkillResource('pet-avatar-creator', 'references/schema.md');
    expect(schema.ok).toBe(true);
    if (schema.ok) expect(schema.text).toContain('avatar.json 字段契约');
  });
});

describe('plugin surface', () => {
  it('declares a valid manifest with the companion.skills capability', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'),
    ) as JsonObject;
    expect(validateManifest(manifest).ok).toBe(true);
    expect(manifest['id']).toBe('pet.skill-filesystem');
    expect(manifest['provides']).toEqual([
      expect.objectContaining({ capability: 'companion.skills@1' }),
    ]);
  });

  it('exposes a closed skill_read schema', () => {
    expect(SKILL_READ_TOOL_SCHEMA['type']).toBe('object');
    expect(SKILL_READ_TOOL_SCHEMA['additionalProperties']).toBe(false);
    expect(SKILL_READ_TOOL_SCHEMA['required']).toEqual(['name']);
    const properties = SKILL_READ_TOOL_SCHEMA['properties'] as JsonObject;
    expect(properties['name']).toMatchObject({ type: 'string' });
    expect(properties['resource']).toMatchObject({ type: 'string' });
    expect(properties['offset']).toMatchObject({ type: 'integer', minimum: 0 });
    expect(String(SKILL_READ_TOOL_SCHEMA['description'])).toContain('48 KiB');
  });

  it('serves scan, catalog, prompt and read through the skills capability', async () => {
    const root = temporaryDirectory();
    writeSkill(root, 'demo', frontmatter('demo', 'Demo skill'), '# Demo body\n');

    const methods = new Map<string, (task: PluginTask, input: JsonValue) => Promise<JsonValue>>();
    const controller = new AbortController();
    const definition = createSkillFilesystemPlugin({ builtinSkillsDir: root });
    definition.activate({
      owner: { pluginId: 'pet.skill-filesystem', instanceId: 'test', generation: 1 },
      signal: controller.signal,
      config: {},
      provide(providerId, provided) {
        expect(providerId).toBe('skills');
        for (const [name, method] of Object.entries(provided)) methods.set(name, method);
      },
      contribute() {},
      effect(factory) {
        factory();
      },
      host: {} as PluginContext['host'],
    });

    const task: PluginTask = { taskId: 'task-1', signal: controller.signal };
    const scan = methods.get('scan');
    expect(scan).toBeDefined();
    const scanned = (await scan?.(task, {})) as JsonObject;
    expect(scanned['ok']).toBe(true);
    const catalog = scanned['catalog'] as JsonObject;
    expect(catalog['revision']).toBe(1);
    expect((catalog['skills'] as JsonValue[]).length).toBe(1);

    const read = (await methods.get('read')?.(task, { name: 'demo' })) as JsonObject;
    expect(read['ok']).toBe(true);
    expect(read['text']).toContain('# Demo body');
    expect(read['truncated']).toBe(false);

    const continued = (await methods.get('read')?.(task, {
      name: 'demo',
      offset: 0,
    })) as JsonObject;
    expect(continued['ok']).toBe(true);
    const invalidOffset = (await methods.get('read')?.(task, {
      name: 'demo',
      offset: -1,
    })) as JsonObject;
    expect(invalidOffset['ok']).toBe(false);

    const prompt = (await methods.get('prompt')?.(task, {})) as JsonObject;
    expect(prompt['ok']).toBe(true);
    expect(prompt['text']).toContain('- demo (builtin)');

    const disabled = new Set(['demo']);
    const disabledCatalog = registryCatalog(
      await methods.get('catalog')?.(task, {
        disabledNames: [...disabled],
      }),
    );
    expect(disabledCatalog['revision']).toBe(1);
  });
});

function registryCatalog(value: JsonValue | undefined): JsonObject {
  expect(value).toBeDefined();
  const result = value as JsonObject;
  expect(result['ok']).toBe(true);
  return result['catalog'] as JsonObject;
}
