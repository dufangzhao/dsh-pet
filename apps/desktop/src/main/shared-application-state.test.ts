import { expect, it } from 'vitest';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FileConfigStore } from '@pet/host-kernel';
import { QQ_SETTINGS_PLUGIN_ID, SPEECH_FEATURE_PLUGIN_ID } from '@pet/contracts';
import { SharedApplicationState } from './shared-application-state.js';
it('only adopted target intents change disabled markers; explicit disable/enable survives restart', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shared-ledger-test-'));
  if (path.dirname(root) !== tmpdir() || !path.basename(root).startsWith('shared-ledger-test-'))
    throw new Error('Unexpected temp directory');
  try {
    await mkdir(path.join(root, 'host-settings'));
    let ledger = await SharedApplicationState.create(root);
    await ledger.record('pet.explicitly-disabled', false);
    await ledger.record('pet.other-action', true);
    ledger = await SharedApplicationState.create(root);
    expect(ledger.disabled('pet.explicitly-disabled')).toBe(true);
    expect(ledger.disabled('pet.skipped-unsupported')).toBe(false);
    expect(ledger.disabled('pet.other-action')).toBe(false);
    await ledger.record('pet.explicitly-disabled', true);
    ledger = await SharedApplicationState.create(root);
    expect(ledger.disabled('pet.explicitly-disabled')).toBe(false);
    const record = await new FileConfigStore(path.join(root, 'host-settings')).read({
      pluginId: 'host.application-state',
      instanceId: 'default',
    });
    expect(record?.data).toEqual({
      guideStep: 'welcome',
      completed: false,
      deferred: false,
      disabled: [],
    });
  } finally {
    await rm(root, { recursive: true });
  }
});

async function withLedger(
  run: (root: string, store: FileConfigStore) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'shared-ledger-test-'));
  if (
    path.resolve(root) !== root ||
    path.dirname(root) !== path.resolve(tmpdir()) ||
    !path.basename(root).startsWith('shared-ledger-test-')
  )
    throw new Error('Unexpected temp directory');
  try {
    await mkdir(path.join(root, 'host-settings'));
    await run(root, new FileConfigStore(path.join(root, 'host-settings')));
  } finally {
    await rm(root, { recursive: true });
  }
}
const applicationIdentity = { pluginId: 'host.application-state', instanceId: 'default' };

it.each([QQ_SETTINGS_PLUGIN_ID, SPEECH_FEATURE_PLUGIN_ID])(
  '%s stays off on old ledgers until explicit enable, then persists independently',
  async (pluginId) => {
    await withLedger(async (root, store) => {
      const legacy = {
        guideStep: 'done',
        completed: true,
        deferred: true,
        disabled: ['pet.other'],
        preserved: { speechEnabled: true },
      };
      expect(
        await store.compareAndSet(applicationIdentity, null, {
          format: 1,
          ...applicationIdentity,
          schemaVersion: 1,
          revision: 1,
          data: legacy,
        }),
      ).toBe(true);
      let ledger = await SharedApplicationState.create(root);
      expect(ledger.disabled(pluginId)).toBe(true);
      expect(ledger.disabled('pet.other')).toBe(true);
      await ledger.record('pet.unrelated', true);
      expect((await store.read(applicationIdentity))?.data['optionalEnabled']).toBeUndefined();
      await ledger.record(pluginId, true);
      ledger = await SharedApplicationState.create(root);
      expect(ledger.disabled(pluginId)).toBe(false);
      expect(ledger.disabled('pet.other')).toBe(true);
      const record = await store.read(applicationIdentity);
      expect(record?.data).toEqual({ ...legacy, optionalEnabled: [pluginId] });
      await ledger.record(pluginId, false);
      ledger = await SharedApplicationState.create(root);
      expect(ledger.disabled(pluginId)).toBe(true);
      expect((await store.read(applicationIdentity))?.data['preserved']).toEqual(legacy.preserved);
    });
  },
);

it('requires explicit QQ opt-in on a fresh profile and preserves the speech choice', async () => {
  await withLedger(async (root, store) => {
    let ledger = await SharedApplicationState.create(root);
    expect(ledger.disabled(QQ_SETTINGS_PLUGIN_ID)).toBe(true);
    await ledger.record(SPEECH_FEATURE_PLUGIN_ID, true);
    ledger = await SharedApplicationState.create(root);
    expect(ledger.disabled(QQ_SETTINGS_PLUGIN_ID)).toBe(true);

    await ledger.record(QQ_SETTINGS_PLUGIN_ID, true);
    ledger = await SharedApplicationState.create(root);
    expect(ledger.disabled(QQ_SETTINGS_PLUGIN_ID)).toBe(false);
    expect((await store.read(applicationIdentity))?.data['optionalEnabled']).toEqual([
      QQ_SETTINGS_PLUGIN_ID,
      SPEECH_FEATURE_PLUGIN_ID,
    ]);

    await ledger.record(QQ_SETTINGS_PLUGIN_ID, false);
    ledger = await SharedApplicationState.create(root);
    expect(ledger.disabled(QQ_SETTINGS_PLUGIN_ID)).toBe(true);
    expect(ledger.disabled(SPEECH_FEATURE_PLUGIN_ID)).toBe(false);
    expect((await store.read(applicationIdentity))?.data['optionalEnabled']).toEqual([
      SPEECH_FEATURE_PLUGIN_ID,
    ]);
  });
});

it('commits concurrent opt-in and opt-out on the same ledger in order', async () => {
  await withLedger(async (root, store) => {
    const ledger = await SharedApplicationState.create(root);
    await ledger.record(SPEECH_FEATURE_PLUGIN_ID, true);

    await Promise.all([
      ledger.record(QQ_SETTINGS_PLUGIN_ID, true),
      ledger.record(SPEECH_FEATURE_PLUGIN_ID, false),
    ]);

    const restarted = await SharedApplicationState.create(root);
    expect(restarted.disabled(QQ_SETTINGS_PLUGIN_ID)).toBe(false);
    expect(restarted.disabled(SPEECH_FEATURE_PLUGIN_ID)).toBe(true);
    expect(await store.read(applicationIdentity)).toMatchObject({
      revision: 4,
      data: { disabled: [SPEECH_FEATURE_PLUGIN_ID], optionalEnabled: [QQ_SETTINGS_PLUGIN_ID] },
    });
  });
});

it.each([QQ_SETTINGS_PLUGIN_ID, SPEECH_FEATURE_PLUGIN_ID])(
  'failed opt-in CAS leaves %s disabled in memory and on disk',
  async (pluginId) => {
    await withLedger(async (root, store) => {
      const ledger = await SharedApplicationState.create(root);
      const current = await store.read(applicationIdentity);
      if (!current) throw new Error('Missing ledger');
      expect(
        await store.compareAndSet(applicationIdentity, current.revision, {
          ...current,
          revision: current.revision + 1,
          data: { ...current.data, deferred: true },
        }),
      ).toBe(true);
      await expect(ledger.record(pluginId, true)).rejects.toMatchObject({
        error: { code: 'conflict' },
      });
      expect(ledger.disabled(pluginId)).toBe(true);
      expect((await SharedApplicationState.create(root)).disabled(pluginId)).toBe(true);
    });
  },
);

it('unknown optional-source intent is rejected rather than silently enabling arbitrary sources', async () => {
  await withLedger(async (root, store) => {
    expect(
      await store.compareAndSet(applicationIdentity, null, {
        format: 1,
        ...applicationIdentity,
        schemaVersion: 1,
        revision: 1,
        data: { disabled: [], optionalEnabled: ['pet.not-an-optional-role'] },
      }),
    ).toBe(true);
    await expect(SharedApplicationState.create(root)).rejects.toMatchObject({
      error: { code: 'not-ready' },
    });
    expect((await store.read(applicationIdentity))?.revision).toBe(1);
  });
});
