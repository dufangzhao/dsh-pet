import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rmdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AgentApprovalDecisionCommand,
  AgentApprovalPrompt,
  AgentPermissionPolicyView,
  JsonObject,
} from '@pet/contracts';
import { validateManifest } from '@pet/contracts/validation';
import {
  AgentApprovalBroker,
  AgentAuditLog,
  AgentPermissionPolicyManager,
  AgentToolRegistry,
  type AgentToolDefinition,
  type ImageGenerationOutput,
  type ImageModelProvider,
} from '@pet/companion-runtime';
import type { PluginContext } from '@pet/plugin-sdk';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createAvatarTools,
  createAvatarToolsPlugin,
  validateAvatarPackDirectory,
  type AvatarInstallPort,
  type AvatarToolsPorts,
} from './index.js';

type TestPolicy = Pick<AgentPermissionPolicyView, 'workspaceRoot'> &
  Partial<Pick<AgentPermissionPolicyView, 'scope' | 'approval' | 'networkPolicy'>>;

async function testRuntime(view: TestPolicy) {
  const policy = new AgentPermissionPolicyManager();
  const updated = await policy.update({
    workspaceRoot: view.workspaceRoot,
    scope: view.scope ?? 'workspace-write',
    approval: view.approval ?? 'auto-workspace',
    networkPolicy: view.networkPolicy ?? 'allow',
    expectedRevision: policy.view().revision,
    confirmFullAccess: true,
  });
  if (!updated.ok) throw new Error(updated.error.code);
  const audit = new AgentAuditLog();
  const broker = new AgentApprovalBroker({ policy, audit, hasOwnerClient: () => true });
  const registry = new AgentToolRegistry({ approvals: broker });
  const controller = new AbortController();
  const context = { taskId: 'test-task', inputId: 'test-input', signal: controller.signal };
  return {
    policy,
    broker,
    registry,
    controller,
    context: { ...context, callId: 'test-call', policy: policy.view() },
    register(tools: readonly AgentToolDefinition[]) {
      for (const definition of tools) registry.register(definition);
    },
    invoke(name: string, args: unknown) {
      return registry.invoke(name, args, context);
    },
    close() {
      controller.abort();
      broker.close();
    },
  };
}

async function testDirectories() {
  const parent = await realpath(tmpdir());
  const temporary = await mkdtemp(path.join(parent, 'pet-tool-avatar-'));
  const root = path.join(temporary, 'workspace');
  const outside = path.join(temporary, 'outside');
  await mkdir(root);
  await mkdir(outside);
  return {
    root,
    outside,
    temporary,
    async close() {
      const resolved = await realpath(temporary);
      if (path.dirname(resolved) !== parent)
        throw new Error('Refusing to remove a foreign directory.');
      await rm(resolved, { recursive: true });
    },
  };
}

const SAFE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64"/></svg>';

function svgManifest(overrides: JsonObject = {}): JsonObject {
  return {
    schemaVersion: 1,
    id: 'tiny',
    name: 'Tiny',
    version: '1.0.0',
    author: 'test',
    license: 'MIT',
    description: '',
    renderer: 'svg',
    preview: 'preview.svg',
    canvas: { width: 64, height: 64 },
    anchors: { footBaselineY: 0.9 },
    hitRegions: { head: [], body: [] },
    physics: {
      idleBreathAmp: 0.01,
      idleBreathPeriodMs: 2000,
      grabSwingStiffness: 0.1,
      grabSwingDamping: 0.8,
      grabMaxTiltDeg: 10,
      landSquashAmp: 0.1,
      walkSpeedPxPerSec: 50,
    },
    states: {},
    expressions: {},
    actions: {},
    vocab: { actions: {}, expressions: {} },
    ...overrides,
  };
}

async function writePack(
  directory: string,
  manifest: JsonObject,
  files: Readonly<Record<string, string | Buffer>> = {},
): Promise<void> {
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'avatar.json'), JSON.stringify(manifest));
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(directory, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

async function validPack(directory: string): Promise<void> {
  await writePack(directory, svgManifest(), { 'preview.svg': SAFE_SVG });
}

function pngBytes(width: number, height: number, salt = 0): Buffer {
  const bytes = Buffer.alloc(33 + salt);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'latin1');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes[24] = 8;
  bytes[25] = 6;
  return bytes;
}

interface ProviderOptions {
  readonly status?: 'ready' | 'unlinked' | 'empty' | 'invalid';
  readonly models?: readonly { readonly id: string; readonly label: string }[];
  readonly images?: readonly ImageGenerationOutput[];
}

function imageProvider(options: ProviderOptions = {}): ImageModelProvider {
  const models = options.models ?? [{ id: 'image-model', label: 'Image model' }];
  const images = options.images ?? [{ mediaType: 'image/png', bytes: pngBytes(1, 1) }];
  return {
    catalog: vi.fn<ImageModelProvider['catalog']>().mockResolvedValue({
      status: options.status ?? 'ready',
      connectorId: 'pet.model-connection-magpie/magpie',
      models,
      defaultModelId: models[0]?.id ?? null,
    }),
    generate: vi
      .fn<ImageModelProvider['generate']>()
      .mockResolvedValue({ ok: true, value: { modelId: 'image-model', images } }),
  };
}

function decision(prompt: AgentApprovalPrompt): AgentApprovalDecisionCommand {
  const { actionDigest, approvalId, policyEpoch } = prompt;
  return { actionDigest, approvalId, policyEpoch, approved: true };
}

let directories: Awaited<ReturnType<typeof testDirectories>>;

beforeEach(async () => {
  directories = await testDirectories();
});

afterEach(async () => {
  await directories.close();
});

async function invokeTool(ports: AvatarToolsPorts, name: string, args: unknown) {
  // `never` keeps destructive installs from parking on an approval the test never answers.
  const runtime = await testRuntime({ workspaceRoot: directories.root, approval: 'never' });
  try {
    runtime.register(createAvatarTools(ports));
    return await runtime.invoke(name, args);
  } finally {
    runtime.close();
  }
}

it('validates the built-in dafeiyu pack from its real bytes', async () => {
  const sample = fileURLToPath(
    new URL('../../../apps/desktop/assets/avatars/dafeiyu', import.meta.url),
  );
  const result = await validateAvatarPackDirectory(sample);
  expect(result).toMatchObject({
    valid: true,
    errors: [],
    avatarId: 'dafeiyu',
    renderer: 'puppet',
    fileCount: 3,
  });
  expect(result.totalBytes).toBeGreaterThan(1_000_000);
});

it('rejects missing assets, unsafe SVG, junction escapes and oversized files', async () => {
  const missing = path.join(directories.temporary, 'missing');
  await writePack(missing, svgManifest());
  const missingResult = await validateAvatarPackDirectory(missing);
  expect(missingResult.valid).toBe(false);
  expect(missingResult.errors.join('\n')).toContain('资源文件不存在: preview.svg');

  const unsafe = path.join(directories.temporary, 'unsafe');
  await writePack(unsafe, svgManifest(), {
    'preview.svg':
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><script>alert(1)</script></svg>',
  });
  const unsafeResult = await validateAvatarPackDirectory(unsafe);
  expect(unsafeResult.valid).toBe(false);
  expect(unsafeResult.errors.join('\n')).toContain('<script');

  const escaped = path.join(directories.temporary, 'escaped');
  await writePack(escaped, svgManifest(), { 'preview.svg': SAFE_SVG });
  const escapeLink = path.join(escaped, 'linked');
  await symlink(directories.outside, escapeLink, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    const escapedResult = await validateAvatarPackDirectory(escaped);
    expect(escapedResult.valid).toBe(false);
    expect(escapedResult.errors.join('\n')).toContain('符号链接');
  } finally {
    // Remove the link itself so the recursive cleanup never walks into the target.
    if (process.platform === 'win32') await rmdir(escapeLink);
    else await rm(escapeLink, { force: true });
  }

  const oversized = path.join(directories.temporary, 'oversized');
  await writePack(oversized, svgManifest(), {
    'preview.svg': SAFE_SVG,
    'huge.png': Buffer.alloc(2 * 1024 * 1024 + 1),
  });
  const oversizedResult = await validateAvatarPackDirectory(oversized);
  expect(oversizedResult.valid).toBe(false);
  expect(oversizedResult.errors.join('\n')).toContain('超过 2 MB 上限');
});

it('rejects hard links that duplicate a pack file', async () => {
  const pack = path.join(directories.temporary, 'hardlinked');
  await writePack(pack, svgManifest(), {
    'preview.svg': SAFE_SVG,
    'shared.bin': Buffer.from('shared'),
  });
  await link(path.join(pack, 'shared.bin'), path.join(pack, 'alias.bin'));
  const result = await validateAvatarPackDirectory(pack);
  expect(result.valid).toBe(false);
  expect(result.errors.join('\n')).toContain('硬链接');
});

it('rejects a namespaced SVG script element', async () => {
  const pack = path.join(directories.temporary, 'namespaced-script');
  await writePack(pack, svgManifest(), {
    'preview.svg':
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:svg="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><svg:script>alert(1)</svg:script></svg>',
  });
  const result = await validateAvatarPackDirectory(pack);
  expect(result.valid).toBe(false);
  expect(result.errors.join('\n')).toContain('<script');
});

it('rejects a namespaced foreignObject element', async () => {
  const pack = path.join(directories.temporary, 'namespaced-foreign');
  await writePack(pack, svgManifest(), {
    'preview.svg':
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xhtml" viewBox="0 0 64 64"><x:foreignObject><body/></x:foreignObject></svg>',
  });
  const result = await validateAvatarPackDirectory(pack);
  expect(result.valid).toBe(false);
  expect(result.errors.join('\n').toLowerCase()).toContain('<foreignobject>');
});

it('rejects an SVG without dimensions or with a non-svg root', async () => {
  const sizeless = path.join(directories.temporary, 'sizeless');
  await writePack(sizeless, svgManifest(), {
    'preview.svg': '<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>',
  });
  const missing = await validateAvatarPackDirectory(sizeless);
  expect(missing.valid).toBe(false);
  expect(missing.errors.join('\n')).toContain('缺少有效的 width/height 或 viewBox');

  const wrongRoot = path.join(directories.temporary, 'wrong-root');
  await writePack(wrongRoot, svgManifest(), {
    'preview.svg': '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>',
  });
  const rooted = await validateAvatarPackDirectory(wrongRoot);
  expect(rooted.valid).toBe(false);
  expect(rooted.errors.join('\n')).toContain('根元素必须是 <svg>');
});

it('rejects DOCTYPE, event handlers, script URLs and external references', async () => {
  const cases = [
    [
      'doctype',
      '<!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"/>',
      'DOCTYPE',
    ],
    [
      'handler',
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xlink" viewBox="0 0 64 64"><rect x:onload="alert(1)" width="4" height="4"/></svg>',
      '事件属性',
    ],
    [
      'script-url',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><a href="javascript:alert(1)"/></svg>',
      '被禁止的 URL',
    ],
    [
      'external',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><image href="https://example.com/a.png"/></svg>',
      '外部 URL',
    ],
    [
      'missing-xmlns',
      '<svg viewBox="0 0 64 64"><rect width="4" height="4"/></svg>',
      'SVG 命名空间',
    ],
    [
      'wrong-xmlns',
      '<svg xmlns="http://example.com/not-svg" viewBox="0 0 64 64"/>',
      'SVG 命名空间',
    ],
    [
      'unbound-prefix',
      '<s:svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"/>',
      'SVG 命名空间',
    ],
    [
      'uppercase-root',
      '<SVG xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"/>',
      '根元素必须是 <svg>',
    ],
    [
      'protocol-relative-href',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><image href="//example.com/a.png"/></svg>',
      '外部 URL',
    ],
    [
      'style-attr-url',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect style="fill: url(//example.com/a#g)" width="4" height="4"/></svg>',
      '外部 URL',
    ],
    [
      'style-block-import',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><style>@import "//example.com/a.css";</style></svg>',
      '@import',
    ],
    [
      'style-cdata-url',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><style><![CDATA[rect { fill: url(https://example.com/a#g); }]]></style></svg>',
      '外部 URL',
    ],
    [
      'style-css-escape',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><style>rect { fill: \\75 rl(//example.com/a#g); }</style></svg>',
      '外部 URL',
    ],
    [
      'fill-relative-url',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect fill="url(/other.svg#g)" width="4" height="4"/></svg>',
      '外部 URL',
    ],
    [
      'split-style-cdata-import',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><style>@imp<![CDATA[ort "//example.com/a.css";]]></style></svg>',
      '@import',
    ],
    [
      'split-style-comment-url',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><style>rect { fill: ur<!--x-->l(//example.com/a#g); }</style></svg>',
      '外部 URL',
    ],
    [
      'uppercase-xmlns-bypass',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect XMLNS="javascript:alert(1)" width="4" height="4"/></svg>',
      '被禁止的 URL',
    ],
    [
      'delimiter-protocol-relative',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><animate values="a;//example.com/x" attributeName="x"/></svg>',
      '外部 URL',
    ],
    [
      'presentation-attr-css-escape',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect fill="\\75 rl(sibling.svg#gradient)" width="4" height="4"/></svg>',
      '外部 URL',
    ],
    [
      'presentation-attr-css-comment',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect filter="/*x*/url(sibling.svg#f)" width="4" height="4"/></svg>',
      '外部 URL',
    ],
  ] as const;
  for (const [name, markup, expected] of cases) {
    const pack = path.join(directories.temporary, name);
    await writePack(pack, svgManifest(), { 'preview.svg': markup });
    const result = await validateAvatarPackDirectory(pack);
    expect(result.valid).toBe(false);
    expect(result.errors.join('\n')).toContain(expected);
  }

  const validPrefixed = path.join(directories.temporary, 'valid-prefixed-svg');
  await writePack(validPrefixed, svgManifest(), {
    'preview.svg':
      '<s:svg xmlns:s="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><s:defs><s:linearGradient id="g"/></s:defs><s:style>rect { fill: url(#g); }</s:style><s:rect width="64" height="64"/></s:svg>',
  });
  expect(await validateAvatarPackDirectory(validPrefixed)).toMatchObject({
    valid: true,
    errors: [],
  });
});

it('rejects a sprite sheet that does not match its clip grid', async () => {
  const sheet = path.join(directories.temporary, 'grid');
  await writePack(
    sheet,
    svgManifest({
      renderer: 'sprite',
      preview: null,
      states: {
        idle: { src: 'idle.png', frameWidth: 4, frameHeight: 4, frames: 2, fps: 8, loop: true },
      },
    }),
    { 'idle.png': pngBytes(4, 4) },
  );
  const result = await validateAvatarPackDirectory(sheet);
  expect(result.valid).toBe(false);
  expect(result.errors.join('\n')).toContain('应为 8x4');
});

it('reports an honest not-ready when no image model is configured', async () => {
  const missing = await invokeTool({}, 'image_generate', {
    prompt: 'a cat',
    outputPath: 'art/cat.png',
  });
  expect(missing).toMatchObject({ ok: false, error: { code: 'not-ready' } });
  if (missing.ok) throw new Error('expected a failure');
  expect(missing.reason).toContain('设置 → 模型 → 生图模型');

  const empty = await invokeTool(
    { imageProvider: imageProvider({ status: 'empty', models: [] }) },
    'image_generate',
    { prompt: 'a cat', outputPath: 'art/cat.png' },
  );
  expect(empty).toMatchObject({ ok: false, error: { code: 'not-ready' } });
  if (empty.ok) throw new Error('expected a failure');
  expect(empty.reason).toBe(missing.reason);
});

it('rejects generated bytes whose magic does not match the declared media type', async () => {
  const spoofed = await invokeTool(
    {
      imageProvider: imageProvider({
        images: [{ mediaType: 'image/png', bytes: Buffer.from('ffd8ffe0', 'hex') }],
      }),
    },
    'image_generate',
    { prompt: 'a cat', outputPath: 'art/cat.png' },
  );
  expect(spoofed).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
  await expect(readdir(path.join(directories.root, 'art'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
});

it('writes single and multiple images into the workspace without temporary files', async () => {
  const single = await invokeTool(
    {
      imageProvider: imageProvider({ images: [{ mediaType: 'image/png', bytes: pngBytes(2, 2) }] }),
    },
    'image_generate',
    { prompt: 'a cat', outputPath: 'art/pic.png' },
  );
  expect(single.ok).toBe(true);
  if (!single.ok) throw new Error(single.error.code);
  const picture = path.join(directories.root, 'art/pic.png');
  expect(single.value).toEqual({
    modelId: 'image-model',
    files: [{ path: picture, relativePath: 'art/pic.png', mediaType: 'image/png', sizeBytes: 33 }],
  });
  expect(await readFile(picture)).toEqual(pngBytes(2, 2));
  expect((await readdir(path.join(directories.root, 'art'))).sort()).toEqual(['pic.png']);

  const many = await invokeTool(
    {
      imageProvider: imageProvider({
        images: [
          { mediaType: 'image/png', bytes: pngBytes(2, 2, 1) },
          { mediaType: 'image/png', bytes: pngBytes(2, 2, 2) },
        ],
      }),
    },
    'image_generate',
    { prompt: 'two cats', outputPath: 'art/sheet.png', count: 2 },
  );
  expect(many.ok).toBe(true);
  if (!many.ok) throw new Error(many.error.code);
  expect(many.value).toMatchObject({
    files: [
      { relativePath: 'art/sheet-1.png', mediaType: 'image/png', sizeBytes: 34 },
      { relativePath: 'art/sheet-2.png', mediaType: 'image/png', sizeBytes: 35 },
    ],
  });
  expect((await readdir(path.join(directories.root, 'art'))).sort()).toEqual([
    'pic.png',
    'sheet-1.png',
    'sheet-2.png',
  ]);
  expect(await readFile(path.join(directories.root, 'art/sheet-2.png'))).toEqual(pngBytes(2, 2, 2));
});

it('refuses to replace an existing image unless overwrite is requested', async () => {
  const art = path.join(directories.root, 'art');
  await mkdir(art, { recursive: true });
  const target = path.join(art, 'cat.png');
  await writeFile(target, 'original');
  const provider = imageProvider({ images: [{ mediaType: 'image/png', bytes: pngBytes(2, 2) }] });

  const refused = await invokeTool({ imageProvider: provider }, 'image_generate', {
    prompt: 'a cat',
    outputPath: 'art/cat.png',
  });
  expect(refused).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(await readFile(target, 'utf8')).toBe('original');
  expect((await readdir(art)).sort()).toEqual(['cat.png']);

  const replaced = await invokeTool({ imageProvider: provider }, 'image_generate', {
    prompt: 'a cat',
    outputPath: 'art/cat.png',
    overwrite: true,
  });
  expect(replaced.ok).toBe(true);
  expect(await readFile(target)).toEqual(pngBytes(2, 2));
  expect((await readdir(art)).sort()).toEqual(['cat.png']);
});

it('lists every multi-image target during classification and writes only those names', async () => {
  const art = path.join(directories.root, 'art');
  await mkdir(art, { recursive: true });
  const sentinel = path.join(art, 'sheet.png');
  await writeFile(sentinel, 'the base name is not an approved target');

  const runtime = await testRuntime({ workspaceRoot: directories.root });
  try {
    const generate = createAvatarTools({}).find(({ name }) => name === 'image_generate')!;
    const assessment = await generate.classify(
      { prompt: 'three cats', outputPath: 'art/sheet.png', count: 3 },
      runtime.context,
    );
    const expected = [1, 2, 3].map((index) => path.join(art, `sheet-${index}.png`));
    expect(assessment.target.split('\n')).toEqual(expected);
    expect(assessment.detail.split('\n')).toEqual(expected);
    expect(assessment.destructive).toBe(false);
  } finally {
    runtime.close();
  }

  const written = await invokeTool(
    {
      imageProvider: imageProvider({
        images: [
          { mediaType: 'image/png', bytes: pngBytes(2, 2, 1) },
          { mediaType: 'image/png', bytes: pngBytes(2, 2, 2) },
        ],
      }),
    },
    'image_generate',
    { prompt: 'two cats', outputPath: 'art/sheet.png', count: 2 },
  );
  expect(written.ok).toBe(true);
  expect((await readdir(art)).sort()).toEqual(['sheet-1.png', 'sheet-2.png', 'sheet.png']);
  expect(await readFile(sentinel, 'utf8')).toBe('the base name is not an approved target');
});

it('marks overwrite as destructive so it always requires approval', async () => {
  const runtime = await testRuntime({ workspaceRoot: directories.root });
  try {
    const generate = createAvatarTools({}).find(({ name }) => name === 'image_generate')!;
    expect(
      await generate.classify(
        { prompt: 'a cat', outputPath: 'art/cat.png', overwrite: true },
        runtime.context,
      ),
    ).toMatchObject({
      riskTier: 'write-workspace',
      destructive: true,
      target: path.join(directories.root, 'art/cat.png'),
    });
  } finally {
    runtime.close();
  }
});

it('requires an explicit image suffix on outputPath', async () => {
  const result = await invokeTool({ imageProvider: imageProvider() }, 'image_generate', {
    prompt: 'a cat',
    outputPath: 'art/cat.gif',
  });
  expect(result).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
});

it('rejects a model format that does not match the approved suffix', async () => {
  const result = await invokeTool(
    {
      imageProvider: imageProvider({
        images: [{ mediaType: 'image/webp', bytes: Buffer.from('RIFF0000WEBP', 'latin1') }],
      }),
    },
    'image_generate',
    { prompt: 'a cat', outputPath: 'art/cat.png' },
  );
  expect(result).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
  await expect(readdir(path.join(directories.root, 'art'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
});

it('refuses to write outside the workspace', async () => {
  const provider = imageProvider();
  for (const outputPath of ['../escape.png', path.join(directories.outside, 'escape.png')]) {
    expect(
      await invokeTool({ imageProvider: provider }, 'image_generate', {
        prompt: 'a cat',
        outputPath,
      }),
    ).toMatchObject({ ok: false, error: { code: 'permission-denied' } });
  }
});

it('classifies avatar_install as a destructive host effect', async () => {
  const pack = path.join(directories.root, 'packs/tiny');
  await validPack(pack);
  const runtime = await testRuntime({ workspaceRoot: directories.root });
  try {
    const install = createAvatarTools({}).find(({ name }) => name === 'avatar_install')!;
    expect(await install.classify({ packDir: 'packs/tiny' }, runtime.context)).toMatchObject({
      riskTier: 'host-effect',
      destructive: true,
      target: pack,
    });
  } finally {
    runtime.close();
  }
});

it('asks the owner before installing under workspace-auto', async () => {
  const pack = path.join(directories.root, 'packs/tiny');
  await validPack(pack);
  const installAvatar = vi
    .fn<AvatarInstallPort>()
    .mockResolvedValue({ ok: true, value: { avatarId: 'tiny', activated: true } });
  const runtime = await testRuntime({ workspaceRoot: directories.root });
  try {
    runtime.register(createAvatarTools({ installAvatar }));
    const pending = runtime.invoke('avatar_install', { packDir: 'packs/tiny' });
    const approval = await vi.waitFor(() => {
      expect(runtime.broker.listApprovals()).toHaveLength(1);
      return runtime.broker.listApprovals()[0]!;
    });
    expect(approval).toMatchObject({ toolName: 'avatar_install', riskTier: 'host-effect' });
    expect(
      runtime.broker.decideApproval({ ...decision(approval), approved: false, reason: 'not now' })
        .ok,
    ).toBe(true);
    expect(await pending).toMatchObject({ ok: false, error: { code: 'permission-denied' } });
    expect(installAvatar).not.toHaveBeenCalled();
  } finally {
    runtime.close();
  }
});

it('refuses an invalid pack without calling the install port', async () => {
  const broken = path.join(directories.root, 'packs/broken');
  await writePack(broken, svgManifest());
  const installAvatar = vi
    .fn<AvatarInstallPort>()
    .mockResolvedValue({ ok: true, value: { avatarId: 'tiny', activated: true } });
  const result = await invokeTool({ installAvatar }, 'avatar_install', { packDir: 'packs/broken' });
  expect(result).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
  if (result.ok) throw new Error('expected a failure');
  expect(result.reason).toContain('preview.svg');
  expect(installAvatar).not.toHaveBeenCalled();
});

it('forwards a verified pack to the install port and returns its outcome', async () => {
  const pack = path.join(directories.root, 'packs/tiny');
  await validPack(pack);
  const installAvatar = vi
    .fn<AvatarInstallPort>()
    .mockResolvedValue({ ok: true, value: { avatarId: 'tiny', activated: true } });
  expect(await invokeTool({ installAvatar }, 'avatar_install', { packDir: 'packs/tiny' })).toEqual({
    ok: true,
    value: { avatarId: 'tiny', activated: true },
  });
  expect(installAvatar).toHaveBeenCalledExactlyOnceWith(
    { packDir: pack, activate: true },
    expect.any(AbortSignal),
  );
});

it('reports not-ready when the host install port is missing', async () => {
  await validPack(path.join(directories.root, 'packs/tiny'));
  const result = await invokeTool({}, 'avatar_install', { packDir: 'packs/tiny' });
  expect(result).toMatchObject({ ok: false, error: { code: 'not-ready' } });
  if (result.ok) throw new Error('expected a failure');
  expect(result.reason).toContain('形象安装端口');
});

it('publishes the avatar-tools capability and registers definitions for the plugin lifetime', async () => {
  const manifest = JSON.parse(await readFile(new URL('../plugin.json', import.meta.url), 'utf8'));
  expect(validateManifest(manifest)).toMatchObject({
    ok: true,
    value: {
      id: 'pet.tool-avatar',
      provides: [{ id: 'avatar-tools', capability: 'companion.agent.tools@1' }],
      permissions: [{ kind: 'files', scope: 'user-selected', access: 'read-write' }],
    },
  });
  const runtime = await testRuntime({ workspaceRoot: directories.root });
  try {
    const methods: Parameters<PluginContext['provide']>[1][] = [];
    const effects: ReturnType<Parameters<PluginContext['effect']>[0]>[] = [];
    const context = {
      provide(provider, handlers) {
        expect(provider).toBe('avatar-tools');
        methods.push(handlers);
      },
      effect(factory) {
        effects.push(factory());
      },
    } satisfies Pick<PluginContext, 'provide' | 'effect'>;
    await createAvatarToolsPlugin({ imageProvider: imageProvider() }, runtime.registry).activate(
      context as PluginContext,
    );
    expect(methods).toHaveLength(1);
    expect(Object.keys(methods[0]!)).toEqual(['describe']);
    expect(
      await methods[0]!['describe']!(
        { taskId: 'test-task', signal: runtime.controller.signal },
        null,
      ),
    ).toMatchObject({ ok: true });
    expect(runtime.registry.listTools().map(({ name }) => name)).toEqual(
      createAvatarTools({ imageProvider: imageProvider() }).map(({ name }) => name),
    );
    await effects[0]?.();
    expect(runtime.registry.listTools()).toEqual([]);
  } finally {
    runtime.close();
  }
});
