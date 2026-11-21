import { mkdtemp, lstat, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { makeError } from '@pet/contracts';
import { MemoryConfigStore } from '@pet/host-kernel';
import { QQAgentLink } from '@pet/local-host';
import { DesktopLocalHostController } from '../main/local-host-controller.js';
import { QQSetupController } from '../main/qq-setup.js';
import * as management from '../../../../packages/local-host/src/management.js';
import * as rendezvous from '../../../../packages/local-host/src/rendezvous.js';
import { createProductionLocalHost } from './composition.js';
import { startLocalHostDaemon } from './daemon.js';

const cleanup: Array<() => Promise<void>> = [];
/** Each Windows ACL/identity check starts PowerShell and compiles its native helper (~0.9s). */
const nativeTimeout = process.platform === 'win32' ? 120_000 : undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
}, nativeTimeout);
async function startDaemon(onStopped: () => void = () => {}) {
  const temporary = await mkdtemp(path.join(tmpdir(), 'local-host-production-')),
    root = await realpath(temporary),
    identity = await lstat(root);
  cleanup.push(async () => {
    const now = await lstat(root);
    expect(await realpath(root)).toBe(root);
    expect(now.dev).toBe(identity.dev);
    expect(now.ino).toBe(identity.ino);
    expect(now.uid).toBe(identity.uid);
    expect(path.dirname(root)).toBe(await realpath(tmpdir()));
    await rm(root, { recursive: true });
  });
  // Production always opens the role profile through openPrivateDirectory; a bare mkdtemp
  // directory only satisfies that contract on POSIX, where mkdtemp already creates 0700.
  const profile = await rendezvous.openPrivateDirectory(path.join(root, 'profile'));
  const composition = createProductionLocalHost({
    dataDirectory: path.join(profile.path, 'plugin-data'),
  });
  const daemon = await startLocalHostDaemon({
    directory: path.join(profile.path, 'management'),
    packageVersion: '0.0.0',
    ...composition,
    onStopped,
  });
  cleanup.push(() => daemon.close());
  return daemon;
}
async function fixture() {
  const daemon = await startDaemon();
  const client = await management.attachLocalManagement(daemon.rendezvous);
  cleanup.push(() => client.close());
  const target = { hostId: client.identity.hostId, bootId: client.identity.bootId };
  return { client, daemon, target };
}
it(
  'retires discovery when stopped before publication finishes',
  async () => {
    const events: string[] = [];
    const start = management.startLocalManagement;
    const publish = rendezvous.publishRendezvous;
    let transportClosed!: () => void;
    const closed = new Promise<void>((resolve) => {
      transportClosed = resolve;
    });
    let exited!: () => void;
    const exit = new Promise<void>((resolve) => {
      exited = resolve;
    });
    vi.spyOn(management, 'startLocalManagement').mockImplementationOnce(async (options) => {
      const server = await start(options);
      return {
        ...server,
        close: async () => {
          await server.close();
          transportClosed();
        },
      };
    });
    vi.spyOn(rendezvous, 'publishRendezvous').mockImplementationOnce(
      async (directory, record, previous) => {
        const publication = await publish(directory, record, previous);
        const client = await management.attachLocalManagement(record);
        try {
          expect(await client.stop()).toMatchObject({ ok: true, value: { phase: 'stopped' } });
          await closed;
          // Let shutdown reach retirement while post-publication verification is still pending.
          await new Promise<void>((resolve) => setImmediate(resolve));
        } finally {
          await client.close();
        }
        return {
          retire: async () => {
            await publication.retire();
            events.push('retired');
          },
        };
      },
    );
    await startDaemon(() => {
      events.push('exited');
      exited();
    });
    await exit;
    expect(events).toEqual(['retired', 'exited']);
  },
  nativeTimeout,
);
it(
  'reads back the account saved by the setup bubble from the same source that settings manages',
  async () => {
    const { client, target } = await fixture();
    const start = vi.fn(async () => client);
    const host = new DesktopLocalHostController({
      start,
      attach: async () => client,
      changed() {},
      companion: {
        handoffCurrentAgent: async () => ({ ok: false, error: makeError('unavailable') }),
      },
    });
    cleanup.push(() => host.close());
    const setup = new QQSetupController({
      host,
      packageInstalled: true,
      officialPackageInstalled: true,
      openExternal: vi.fn(),
      freshProfile: () => true,
      store: new MemoryConfigStore(),
      changed() {},
    });
    await setup.updateProgress({ selection: 'existing', deferred: false, expectedRevision: 0 });
    expect(start).not.toHaveBeenCalled();
    await setup.prepare({ expectedRevision: 1 });
    const first = (await setup.getState()).source;
    if (!first) throw new Error('Missing authenticated OneBot source');
    const input = {
      ...target,
      accountId: '12345',
      expectedConfigRevision: first.configRevision,
      expectedProgressRevision: 1,
    };
    await expect(setup.saveAccount({ ...input, bootId: 'old-boot' })).rejects.toMatchObject({
      error: { code: 'stale-owner' },
    });
    await setup.saveAccount(input);
    const saved = await setup.getState();
    expect(saved.source).toMatchObject({
      ...target,
      accountId: '12345',
      reverseUrl: first.reverseUrl,
      configRevision: first.configRevision + 1,
      appliedRevision: null,
      phase: 'disabled',
    });
    await expect(setup.saveAccount(input)).rejects.toMatchObject({ error: { code: 'conflict' } });
    const readback = await client.view(target);
    if (!readback.ok) throw new Error('Unable to read back source');
    const row = readback.value.sources.find((source) => source.protocol === 'onebot-v11');
    if (row?.settings.protocol !== 'onebot-v11') throw new Error('Missing OneBot settings');
    expect(row.settings.accountId).toBe('12345');
    expect(row.desiredEnabled).toBe(false);
    expect(row.credential.available).toBe(false);
    const edit = await host.saveSource({
      ...target,
      protocol: 'onebot-v11',
      expectedRevision: row.configRevision,
      settings: { ...row.settings, accountId: '67890', listenPort: 0 },
    });
    expect(edit).toMatchObject({ ok: true, value: { error: null } });
    expect((await setup.getState()).source).toMatchObject({ accountId: '67890', reverseUrl: '' });
    const oldProfile = new QQSetupController({
      host,
      store: new MemoryConfigStore(),
      packageInstalled: true,
      officialPackageInstalled: true,
      openExternal: vi.fn(),
      freshProfile: () => false,
      changed() {},
    });
    expect((await oldProfile.getState()).autoPrompt).toBe(false);
  },
  nativeTimeout,
);
it(
  'composes actual QQ sources AgentLink execution and management without granting source trust or starting another Core',
  async () => {
    const { client, daemon, target } = await fixture();
    const view = await client.view(target);
    if (!view.ok) throw new Error('No production view');
    expect(view.value.sources).toHaveLength(2);
    expect(view.value.agentLink.phase).toBe('disabled');
    for (const protocol of ['official', 'onebot-v11', 'agent-link'] as const) {
      const review = await client.reviewSource({ ...target, protocol });
      expect(review).toMatchObject({
        ok: true,
        value: { protocol, trusted: false, preset: 'deny' },
      });
    }
    const source = view.value.sources.find((value) => value.protocol === 'official');
    if (!source || !source.credential.version) throw new Error('Missing source slot');
    const committed = await client.setCredential(
      {
        ...target,
        purpose: 'qq-source',
        protocol: 'official',
        expectedRevision: source.configRevision,
        expectedCredentialVersion: source.credential.version,
      },
      'synthetic-production-source-key-123',
    );
    expect(committed).toMatchObject({ ok: true, value: { error: null } });
    await client.close();
    expect(client.signal.aborted).toBe(true);
    const second = await management.attachLocalManagement(daemon.rendezvous);
    cleanup.push(() => second.close());
    const still = await second.view(target);
    if (!still.ok) throw new Error('Daemon was not independent');
    expect(
      still.value.sources.find((value) => value.protocol === 'official')?.credential.available,
    ).toBe(true);
    expect((await second.stop()).ok).toBe(true);
  },
  nativeTimeout,
);
it(
  'applies official QQ setup through the authenticated desktop host and reports a credential refusal',
  async () => {
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      expect(String(url)).toBe('https://api.bot.qq.com/app/getAppAccessToken');
      return Response.json({ code: 100016 });
    });
    const { client, target } = await fixture();
    const host = new DesktopLocalHostController({
      start: async () => client,
      attach: async () => client,
      changed() {},
      companion: {
        handoffCurrentAgent: async () => ({ ok: false, error: makeError('unavailable') }),
      },
    });
    cleanup.push(() => host.close());
    const setup = new QQSetupController({
      host,
      store: new MemoryConfigStore(),
      packageInstalled: true,
      officialPackageInstalled: true,
      freshProfile: () => true,
      openExternal: vi.fn(),
      changed() {},
    });
    await setup.updateProgress({ selection: 'official', deferred: false, expectedRevision: 0 });
    await setup.prepare({ expectedRevision: 1 });
    const captured = { ...target, expectedProgressRevision: 1 };
    const source = async () => {
      const current = (await setup.getState()).officialSource;
      if (!current) throw new Error('Missing authenticated official source');
      return current;
    };
    const appId = '12345';
    await setup.manageOfficial({
      ...captured,
      kind: 'save-app-id',
      expectedConfigRevision: (await source()).configRevision,
      appId,
    });
    const saved = await source();
    const draft = {
      ...captured,
      kind: 'set-secret' as const,
      expectedConfigRevision: saved.configRevision,
      expectedCredentialVersion: saved.credential.version,
      value: 'synthetic-desktop-source-secret',
    };
    await setup.manageOfficial(draft);
    await expect(setup.manageOfficial(draft)).rejects.toMatchObject({
      error: { code: 'conflict' },
    });
    const review = await setup.reviewOfficial(captured);
    const policy = {
      ...captured,
      expectedDigest: review.digest,
      expectedPermissionEpoch: review.permissionEpoch,
    };
    expect(review).toMatchObject({ trusted: false, preset: 'deny' });
    await expect(setup.manageOfficial({ ...policy, kind: 'allow' })).rejects.toMatchObject({
      error: { code: 'permission-denied' },
    });
    await setup.manageOfficial({ ...policy, kind: 'trust' });
    const trusted = await setup.reviewOfficial(captured);
    expect(trusted).toMatchObject({ trusted: true, preset: 'deny' });
    await setup.manageOfficial({
      ...policy,
      kind: 'allow',
      expectedPermissionEpoch: trusted.permissionEpoch,
    });
    expect(request).not.toHaveBeenCalled();
    const enabled = await source();
    await setup.manageOfficial({
      ...captured,
      kind: 'set-enabled',
      enabled: true,
      expectedControlRevision: enabled.controlRevision,
      expectedConfigRevision: enabled.configRevision,
      expectedCredentialVersion: enabled.credential.version,
    });
    await vi.waitFor(async () => {
      expect(await source()).toMatchObject({
        appId,
        desiredEnabled: true,
        phase: 'failed',
        error: { code: 'auth-failed' },
      });
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(await setup.getState())).not.toContain(draft.value);
    expect(await client.view(target)).toMatchObject({
      value: {
        sources: expect.arrayContaining([
          expect.objectContaining({ protocol: 'official', phase: 'failed' }),
        ]),
      },
    });
  },
  nativeTimeout,
);

it(
  'returns the Agent target commit receipt even when another writer changes target and key version before the facade resumes',
  async () => {
    const { client, target } = await fixture();
    const first = await client.view(target);
    if (!first.ok) throw new Error('No view');
    const original = QQAgentLink.prototype.saveTarget;
    vi.spyOn(QQAgentLink.prototype, 'saveTarget').mockImplementation(async function (
      this: QQAgentLink,
      input: unknown,
    ) {
      const committed = await original.call(this, input);
      await original.call(this, {
        expectedRevision: committed.revision,
        baseUrl: 'http://127.0.0.1:19992',
        agentId: 'different-agent',
        agentEpoch: 'different-epoch',
      });
      return committed;
    });
    const result = await client.saveAgentSettings({
      ...target,
      expectedRevision: first.value.agentLink.revision,
      baseUrl: 'http://127.0.0.1:19991',
      agentId: 'captured-agent',
      agentEpoch: 'captured-epoch',
    });
    if (!result.ok) throw new Error('Target commit was lost');
    expect(result.value.view.agentLink.revision).toBe(first.value.agentLink.revision + 1);
    expect(result.value.view.agentLink.target).toEqual({
      baseUrl: 'http://127.0.0.1:19991',
      agentId: 'captured-agent',
      agentEpoch: 'captured-epoch',
    });
    const current = await client.view(target);
    if (!current.ok) throw new Error('No live view');
    expect(current.value.agentLink.target.agentId).toBe('different-agent');
    expect(current.value.agentLink.credentialVersion).not.toBe(
      result.value.view.agentLink.credentialVersion,
    );
  },
  nativeTimeout,
);
it(
  'sets an Agent key while its plugin is disabled and a same-target no-op preserves the captured slot',
  async () => {
    const { client, target } = await fixture();
    const initial = await client.view(target);
    if (!initial.ok) throw new Error('No view');
    const saved = await client.saveAgentSettings({
      ...target,
      expectedRevision: initial.value.agentLink.revision,
      baseUrl: 'http://127.0.0.1:19993',
      agentId: 'agent-captured',
      agentEpoch: 'epoch-captured',
    });
    if (!saved.ok) throw new Error('No target receipt');
    const source = saved.value.view.agentLink;
    const keyed = await client.setCredential(
      {
        ...target,
        purpose: 'agent-link',
        expectedRevision: source.revision,
        expectedCredentialVersion: source.credentialVersion,
      },
      'synthetic-production-agent-token-0123456789',
    );
    if (!keyed.ok) throw new Error('No key receipt');
    expect(keyed.value.view.agentLink.hasCredential).toBe(true);
    expect(keyed.value.view.agentLink.phase).toBe('offline');
    const noOp = await client.saveAgentSettings({
      ...target,
      expectedRevision: source.revision,
      ...source.target,
    });
    if (!noOp.ok) throw new Error('No no-op receipt');
    expect(noOp.value.view.agentLink.revision).toBe(source.revision);
    expect(noOp.value.view.agentLink.credentialVersion).toBe(
      keyed.value.view.agentLink.credentialVersion,
    );
    expect(noOp.value.view.agentLink.hasCredential).toBe(true);
    expect(
      await client.setAgentEnabled({
        ...target,
        expectedRevision: source.revision,
        expectedCredentialVersion: source.credentialVersion,
        enabled: false,
      }),
    ).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const cleared = await client.clearCredential({
      ...target,
      purpose: 'agent-link',
      expectedRevision: source.revision,
      expectedCredentialVersion: keyed.value.view.agentLink.credentialVersion,
    });
    expect(cleared).toMatchObject({
      ok: true,
      value: { error: null, view: { agentLink: { hasCredential: false } } },
    });
  },
  nativeTimeout,
);
