import { build as bundle } from 'esbuild';
import { build as buildRenderer } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(root, '../..');
const realWorkspace = await fs.realpath(workspace);
const require = createRequire(import.meta.url);
await import('../../plugins/profile/build.mjs');
execFileSync(process.execPath, ['build.mjs'], {
  cwd: path.join(workspace, 'plugins/text-client'),
  stdio: 'inherit',
});
for (const entry of await fs.readdir(path.join(workspace, 'plugins'), { withFileTypes: true })) {
  if (!entry.isDirectory() || entry.name === 'text-client') continue;
  const directory = path.join(workspace, 'plugins', entry.name);
  try {
    await fs.access(path.join(directory, 'plugin.json'));
    await fs.access(path.join(directory, 'src/index.ts'));
  } catch (error) {
    if (error.code === 'ENOENT') continue;
    throw error;
  }
  await bundle({
    entryPoints: [path.join(directory, 'src/index.ts')],
    outfile: path.join(directory, 'dist/index.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['cortico/*', 'tsx/*'],
  });
}
const admissionEntry = path.join(workspace, '.cache/build-admission/index.cjs');
await bundle({
  entryPoints: [path.join(root, 'scripts/builtin-admission.ts')],
  outfile: admissionEntry,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
});
await require(admissionEntry).generateAdmission(workspace);
const avatarSource = path.join(root, 'assets/avatars');
const dist = path.join(root, 'dist');
const avatarOutput = path.join(dist, 'avatars');
const realDist = await fs.realpath(dist).catch((error) => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});
if (realDist !== null) {
  if (path.relative(await fs.realpath(root), realDist) !== 'dist')
    throw new Error('Desktop build output must stay inside dist');
  await fs.rm(avatarOutput, { recursive: true, force: true });
}
if (
  await fs.lstat(avatarSource).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  })
)
  await fs.cp(avatarSource, avatarOutput, { recursive: true });
// Ship the single-source skill bundle; every segment is checked from the physical
// workspace root so a directory junction cannot redirect the copy outside the checkout.
const skillSource = await realDirectory(realWorkspace, ['.agents', 'skills', 'pet-avatar-creator']);
const skillEntry = await fs.lstat(path.join(skillSource, 'SKILL.md'), { bigint: true });
if (skillEntry.isSymbolicLink() || !skillEntry.isFile())
  throw new Error('.agents/skills/pet-avatar-creator/SKILL.md must be a regular file');
const skillsOutput = path.join(dist, 'skills');
await fs.mkdir(skillsOutput, { recursive: true });
const realSkills = await fs.realpath(skillsOutput);
if (path.relative(await fs.realpath(root), realSkills) !== path.join('dist', 'skills'))
  throw new Error('Desktop skill output must stay inside dist');
const skillTarget = path.join(realSkills, 'pet-avatar-creator');
await fs.rm(skillTarget, { recursive: true, force: true });
await copyRegularTree(realWorkspace, skillSource, skillTarget);
// Stage 3 of the built-in Skill runs these from scripts/; ship the same sources here.
const avatarPackTools = await realDirectory(realWorkspace, ['tools', 'avatar-pack']);
const scriptsTarget = path.join(skillTarget, 'scripts');
await fs.mkdir(scriptsTarget, { recursive: true });
for (const name of ['process_avatar.py', 'validate_avatar.py']) {
  const source = path.join(avatarPackTools, name);
  const info = await fs.lstat(source, { bigint: true });
  if (info.isSymbolicLink() || !info.isFile())
    throw new Error(`tools/avatar-pack/${name} must be a regular file`);
  await fs.copyFile(source, path.join(scriptsTarget, name));
}
await fs.mkdir(path.join(root, 'dist/local-agent'), { recursive: true });
await fs.copyFile(
  path.join(root, 'src/main/local-agent-entry.mjs'),
  path.join(root, 'dist/local-agent/main.mjs'),
);
await bundle({
  entryPoints: [path.join(root, 'src/main/index.ts')],
  outfile: path.join(root, 'dist/main/desktop.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['electron'],
  banner: {
    js: "import { createRequire as __petCreateRequire } from 'node:module'; const require = __petCreateRequire(import.meta.url);",
  },
  sourcemap: true,
});
// A packaged Electron executable boots resources/app even when passed a role directory.
// Dispatch only the fixed native role; no module path is accepted from caller input.
await fs.writeFile(
  path.join(root, 'dist/main/index.mjs'),
  "if (process.argv.some((value) => value.startsWith('--local-host-profile='))) {\n" +
    "  await import('../local-host-app/main.mjs');\n" +
    '} else {\n' +
    "  await import('./desktop.mjs');\n" +
    '}\n',
);
// Main's bundled native rendezvous helper resolves this fixed sibling from import.meta.url.
for (const script of ['windows-private-directory.ps1', 'owned-process.ps1'])
  await fs.copyFile(
    path.join(workspace, 'packages/local-host/src', script),
    path.join(root, 'dist/main', script),
  );
// Only Desktop role code is bundled here. Reviewed factories, SDK and kernel retain
// their installed physical package roots and one module identity under the TS loader.
const localHostApp = path.join(root, 'dist/local-host-app');
await bundle({
  entryPoints: [path.join(root, 'src/main/local-host-entry.ts')],
  outfile: path.join(localHostApp, 'role.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  packages: 'external',
  plugins: [
    {
      name: 'external-local-host-package',
      setup(build) {
        build.onResolve({ filter: /packages\/local-host\/src\/.*\.js$/ }, () => ({
          path: '@pet/local-host',
          external: true,
        }));
      },
    },
  ],
  sourcemap: true,
});
const desktopPackage = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
await fs.writeFile(
  path.join(localHostApp, 'package.json'),
  JSON.stringify({
    name: 'pet-local-plugin-host',
    version: desktopPackage.version,
    type: 'module',
    main: 'main.mjs',
  }),
);
await fs.writeFile(
  path.join(localHostApp, 'main.mjs'),
  "import { register } from 'tsx/esm/api';\nprocess.env.TSX_DISABLE_CACHE = '1';\nregister({ tsconfig: false });\nawait import('./role.mjs');\n",
);
await bundle({
  entryPoints: [path.join(root, 'src/preload/index.ts')],
  outfile: path.join(root, 'dist/preload/index.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
  sourcemap: true,
});
await bundle({
  entryPoints: [path.join(root, 'src/runtime/worker.ts')],
  outfile: path.join(root, 'dist/runtime/worker.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  sourcemap: true,
});
for (const renderer of ['pet', 'console']) {
  await buildRenderer({
    configFile: false,
    root: path.join(root, 'src/renderer', renderer),
    base: './',
    plugins: renderer === 'pet' ? [tailwindcss()] : [],
    resolve: { alias: { '@openbone/core': '@openbone/core/lite' } },
    build: { outDir: path.join(root, 'dist/renderer', renderer), emptyOutDir: true },
  });
}
function within(root, target) {
  const relative = path.relative(root, target);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}
/**
 * Walk fixed segments from the physical workspace root. realpath() alone follows a
 * junction to its target; checking each real parent as well keeps every step inside.
 */
async function realDirectory(root, segments) {
  let parent = root;
  for (const name of segments) {
    const current = path.join(parent, name);
    const info = await fs.lstat(current, { bigint: true });
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new Error(`${current} must be a regular directory`);
    const resolved = await fs.realpath(current);
    if (path.relative(parent, path.dirname(resolved)) !== '' || !within(root, resolved))
      throw new Error(`${current} must stay inside ${root}`);
    parent = resolved;
  }
  return parent;
}
/** Copy only regular files; verify every directory against its real parent as we descend. */
async function copyRegularTree(root, source, target) {
  await fs.mkdir(target, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    const info = await fs.lstat(from, { bigint: true });
    if (info.isSymbolicLink()) throw new Error(`Skill source contains a link: ${from}`);
    if (info.isDirectory()) {
      const resolved = await fs.realpath(from);
      if (path.relative(source, path.dirname(resolved)) !== '' || !within(root, resolved))
        throw new Error(`Skill source escapes its root: ${from}`);
      await copyRegularTree(root, resolved, to);
    } else if (info.isFile()) {
      await fs.copyFile(from, to);
    } else {
      throw new Error(`Nonregular skill source: ${from}`);
    }
  }
}
