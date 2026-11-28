import fs from 'node:fs/promises';
import path from 'node:path';
import { discoverPlugins } from '../../../packages/host-kernel/src/runtime/discovery.js';
import {
  APPLICATION_PLUGIN_IDS,
  DESKTOP_COMPANION_PLUGIN_ID,
  DEMO_PLUGIN_IDS,
  SPEECH_OUTPUT_PLUGIN_IDS,
  SPEECH_FEATURE_PLUGIN_ID,
  QQ_SETTINGS_PLUGIN_ID,
  SETTINGS_UI_PLUGIN_ID,
  VOICE_CAPTURE_PLUGIN_ID,
  VOICE_INPUT_PLUGIN_IDS,
} from '../../../packages/contracts/src/index.js';
export async function generateAdmission(workspace: string): Promise<void> {
  const admitted = new Set<string>([
    DESKTOP_COMPANION_PLUGIN_ID,
    QQ_SETTINGS_PLUGIN_ID,
    SETTINGS_UI_PLUGIN_ID,
    SPEECH_FEATURE_PLUGIN_ID,
    VOICE_CAPTURE_PLUGIN_ID,
    ...Object.values(APPLICATION_PLUGIN_IDS),
    ...Object.values(DEMO_PLUGIN_IDS),
    ...Object.values(SPEECH_OUTPUT_PLUGIN_IDS),
    ...Object.values(VOICE_INPUT_PLUGIN_IDS),
  ]);
  const found = await discoverPlugins([
    { directory: path.join(workspace, 'plugins'), origin: 'builtin' },
  ]);
  if (!found.complete) throw new Error('Incomplete builtin discovery');
  const plugins = Object.fromEntries(
    found.plugins
      .filter((p) => admitted.has(p.manifest.id))
      .map((p) => [p.manifest.id, { files: p.files }]),
  );
  for (const id of admitted) if (!plugins[id]) throw new Error('Missing first-party source: ' + id);
  await fs.writeFile(
    path.join(workspace, 'apps/desktop/src/main/builtin-admission.json'),
    JSON.stringify({ version: 1, plugins }, null, 2) + String.fromCharCode(10),
  );
}
