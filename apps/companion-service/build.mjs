import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

for (const name of [
  'state-sqlite',
  'cloud-exec',
  'harness-cortico',
  'model-connection-magpie',
  'model-connection-manual',
  'skill-filesystem',
  'agent-tools',
  'tool-avatar',
  'asr-magpie',
  'shared-voice',
  'tts-magpie',
  'shared-speech',
  'shared-qq',
  'qq-official',
  'qq-onebot',
  'qq-participation-magpie',
  'qq-media-codec',
  'text-client',
]) {
  execFileSync(process.execPath, ['build.mjs'], {
    cwd: fileURLToPath(new URL(`../../plugins/${name}/`, import.meta.url)),
    stdio: 'inherit',
  });
}
await build({
  entryPoints: ['main', 'migrate'].map((name) =>
    fileURLToPath(new URL(`./src/${name}.ts`, import.meta.url)),
  ),
  outdir: fileURLToPath(new URL('./dist/', import.meta.url)),
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node26',
  format: 'esm',
  sourcemap: true,
  packages: 'external',
});
await copyFile(
  new URL('./src/voice-connection-sample.pcm', import.meta.url),
  new URL('./dist/voice-connection-sample.pcm', import.meta.url),
);
