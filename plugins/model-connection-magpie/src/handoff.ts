import { type CompanionMagpieModel } from '@pet/contracts';
import { jsonPreflight } from '@pet/contracts/validation';
import { parseResponsesConnectionSettings } from '@pet/companion-runtime';
import { exactKeys, record } from '@pet/host-kernel';
import {
  catalogText,
  MAGPIE_LOCAL_CLIENT_ID,
  noCatalog,
  readMagpieJsonFile,
  readyCatalog,
  type MagpieCatalogFeed,
} from './catalog.js';

function parseHandoff(source: unknown): MagpieCatalogFeed {
  const checked = jsonPreflight(source);
  const data = checked.ok ? record(checked.value) : null;
  if (data && Object.keys(data).length === 0) return noCatalog('unlinked');
  if (
    !data ||
    !exactKeys(data, ['version', 'baseUrl', 'clientId', 'models']) ||
    data['version'] !== 1 ||
    data['clientId'] !== MAGPIE_LOCAL_CLIENT_ID ||
    !Array.isArray(data['models'])
  )
    return noCatalog('invalid');

  const { baseUrl } = parseResponsesConnectionSettings({
    baseUrl: data['baseUrl'],
    model: '',
    authMode: 'local-client-id',
  });
  const gateway = new URL(baseUrl);
  if (gateway.protocol !== 'http:' || gateway.pathname !== '/v1') return noCatalog('invalid');

  const models: CompanionMagpieModel[] = [];
  const ids = new Set<string>();
  for (const item of data['models']) {
    const model = record(item);
    if (
      !model ||
      !exactKeys(model, ['id', 'label']) ||
      !catalogText(model['id'], 128) ||
      !catalogText(model['label'], 160) ||
      ids.has(model['id'])
    )
      return noCatalog('invalid');
    ids.add(model['id']);
    models.push({ id: model['id'], label: model['label'] });
  }
  return readyCatalog(baseUrl, models);
}

/** This path is provided by the desktop worker, outside the renderer and HTTP command surface. */
export async function readMagpieHandoff(filePath: string | undefined): Promise<MagpieCatalogFeed> {
  if (filePath === undefined) return noCatalog('unlinked');
  try {
    const contents = await readMagpieJsonFile(filePath);
    return contents === undefined ? noCatalog('unlinked') : parseHandoff(contents);
  } catch {
    return noCatalog('invalid');
  }
}
