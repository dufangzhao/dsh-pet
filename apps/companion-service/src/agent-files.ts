import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, realpath, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { makeError, type AgentPermissionPolicyView, type Result } from '@pet/contracts';
import { validateAgentPermissionPolicyView } from '@pet/contracts/validation';
import type { AgentPermissionPolicyStore } from '@pet/companion-runtime';
import { FileConfigStore, KernelFault, type StoredConfig } from '@pet/host-kernel';
import { openStateDatabase } from '@pet/state-sqlite';

const policyIdentity = { pluginId: 'host.agent-policy', instanceId: 'default' };

export async function readAgentFile(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function writeAgentFile(file: string, value: unknown): Promise<void> {
  const temporary = file + '.' + randomUUID() + '.tmp';
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(value) + '\n');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary);
    throw error;
  }
}

export async function openAgentPolicyStore(data: string): Promise<AgentPermissionPolicyStore> {
  const root = path.join(data, 'agent-policy');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const store = new FileConfigStore(root);
  const read = (config: StoredConfig | null): Result<AgentPermissionPolicyView | null> => {
    if (!config) return { ok: true, value: null };
    if (config.schemaVersion !== 1) return { ok: false, error: makeError('invalid-input') };
    return validateAgentPermissionPolicyView(config.data);
  };

  const withWriter = async <T>(run: () => Promise<T>): Promise<T> => {
    const stat = await lstat(root);
    if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(root, await realpath(root)))
      throw new KernelFault('permission-denied');
    // FileConfigStore uses an exclusive sidecar. The existing OS-backed writer boundary
    // proves no live policy writer owns it before recovery removes a crashed writer's lock.
    const writer = openStateDatabase(root);
    try {
      for (const name of await readdir(root))
        if (/^[a-f0-9]{64}\.lock$/u.test(name)) await unlink(path.join(root, name));
      return await run();
    } finally {
      writer.close();
    }
  };

  const save = async (policy: AgentPermissionPolicyView, revision: number | null) => {
    const next: StoredConfig = {
      ...policyIdentity,
      format: 1,
      schemaVersion: 1,
      revision: (revision ?? 0) + 1,
      data: { ...policy },
    };
    try {
      return await store.compareAndSet(policyIdentity, revision, next);
    } catch (error) {
      // A failed sidecar cleanup can occur after the atomic rename has committed.
      const current = await store.read(policyIdentity);
      if (current?.revision === next.revision) return true;
      throw error;
    }
  };

  await withWriter(async () => {
    if (await store.read(policyIdentity)) return;
    const legacy = await readAgentFile(path.join(data, 'agent-policy.json'));
    if (legacy === undefined) return;
    const policy = validateAgentPermissionPolicyView(legacy);
    if (!policy.ok) throw new KernelFault(policy.error.code);
    if (!(await save(policy.value, null))) throw new KernelFault('conflict');
  });
  return {
    read: async () => read(await store.read(policyIdentity)),
    async write(next, expectedRevision) {
      return withWriter(async () => {
        const stored = await store.read(policyIdentity);
        const current = read(stored);
        if (!current.ok) return current;
        if (
          (current.value?.revision ?? 1) !== expectedRevision ||
          !(await save(next, stored?.revision ?? null))
        )
          return { ok: false, error: makeError('conflict') };
        return { ok: true, value: null };
      });
    },
  };
}
