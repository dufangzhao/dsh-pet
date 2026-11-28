import { lstat, mkdir, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  CloudExecutionArtifact,
  CloudExecutionResult,
  CloudReconcileResult,
} from '@pet/cloud-exec';
import { makeError, type PluginManifest } from '@pet/contracts';
import { KernelFault } from '@pet/host-kernel';
import { definePlugin } from '@pet/plugin-sdk';
import { DOCUMENT_EXECUTION_CAPABILITY } from './core-plugin.js';
import { json, object } from './json.js';

export const documentExecutionProvider = 'document';
const files = { kind: 'files', scope: 'plugin-data', access: 'read-write' } as const;
const readFiles = { ...files, access: 'read' } as const;
const executionIdPattern = /^exec-[a-f0-9]{48}$/;
const maximumDocumentBytes = 24_576;
const pageSize = 8;

export const documentExecutionManifest: PluginManifest = {
  schemaVersion: 1,
  id: 'pet.document-execution',
  version: '0.1.0',
  displayName: { en: 'Document work', 'zh-CN': '文档任务' },
  description: { en: 'Save generated text documents', 'zh-CN': '保存生成的文本文档' },
  license: 'MIT',
  host: '^1.0.0',
  platforms: ['win32-x64'],
  entries: { runtime: 'src/document-execution.ts' },
  permissions: [files],
  provides: [
    {
      id: documentExecutionProvider,
      capability: DOCUMENT_EXECUTION_CAPABILITY,
      features: { methodPermissions: { execute: [files], reconcile: [readFiles] } },
    },
  ],
};

function documentMediaType(name: unknown): string | null {
  if (
    typeof name !== 'string' ||
    name.length > 80 ||
    name.trim() !== name ||
    /[<>:"/\\|?*]/u.test(name) ||
    [...name].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) ||
    /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?=\.|$)/iu.test(name) ||
    Buffer.from(name, 'utf8').toString('utf8') !== name
  )
    return null;
  switch (path.win32.extname(name).toLowerCase()) {
    case '.md':
      return 'text/markdown';
    case '.txt':
      return 'text/plain';
    default:
      return null;
  }
}

function documentRelativePath(executionId: string, name: string): string {
  return `${executionId}/${name}`;
}

export function isDocumentExecutionArtifactPath(
  executionId: string,
  name: string,
  relativePath: string,
): boolean {
  return (
    executionIdPattern.test(executionId) &&
    documentMediaType(name) !== null &&
    relativePath === documentRelativePath(executionId, name)
  );
}

function documentRequest(input: unknown) {
  const request = object(input);
  const document = object(request?.['document']);
  const executionId = request?.['executionId'];
  const name = document?.['path'];
  const content = document?.['content'];
  const mediaType = documentMediaType(name);
  if (
    !request ||
    Object.keys(request).length !== 2 ||
    !document ||
    Object.keys(document).length !== 2 ||
    typeof executionId !== 'string' ||
    !executionIdPattern.test(executionId) ||
    typeof name !== 'string' ||
    !mediaType ||
    typeof content !== 'string' ||
    !content.trim()
  )
    throw new KernelFault('invalid-input');
  const bytes = Buffer.from(content, 'utf8');
  if (
    bytes.length > maximumDocumentBytes ||
    bytes.toString('utf8') !== content ||
    bytes.includes(0)
  )
    throw new KernelFault('invalid-input');
  return { executionId, name, bytes, mediaType };
}

async function ownedRoot(directory: string): Promise<string> {
  const root = await realpath(directory);
  if (path.relative(directory, root) || (await lstat(directory)).isSymbolicLink())
    throw new KernelFault('permission-denied');
  return root;
}

function artifactFor(executionId: string, name: string, mediaType: string, sizeBytes: number) {
  return {
    path: name,
    relativePath: documentRelativePath(executionId, name),
    mediaType,
    sizeBytes,
  };
}

function outcome(
  executionId: string,
  artifact: CloudExecutionArtifact,
  recovered: boolean,
): CloudExecutionResult {
  return {
    jobId: executionId,
    status: recovered ? 'unknown' : 'exited',
    exitCode: recovered ? null : 0,
    stdout: '',
    stderr: '',
    logsTruncated: false,
    settled: true,
    artifacts: [artifact],
    error: recovered ? makeError('unavailable', false) : null,
  };
}

async function publishedArtifact(root: string, executionId: string) {
  const directory = path.join(root, executionId);
  const names = await readdir(directory);
  const candidates = names.filter((name) => documentMediaType(name) !== null);
  const name = candidates.length === 1 ? candidates[0] : undefined;
  if (!name) return null;
  const mediaType = documentMediaType(name);
  const target = path.join(directory, name);
  const stat = await lstat(target);
  if (
    !mediaType ||
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > maximumDocumentBytes ||
    stat.size === 0 ||
    (await realpath(target)) !== target
  )
    return null;
  return artifactFor(executionId, name, mediaType, stat.size);
}

export const documentExecutionDefinition = definePlugin({
  activate(ctx) {
    const dataDirectory = ctx.dataDirectory;
    if (!dataDirectory) throw new Error('Document work requires a plugin data directory');
    ctx.provide(documentExecutionProvider, {
      async execute(task, input) {
        try {
          const { executionId, name, bytes, mediaType } = documentRequest(input);
          task.signal.throwIfAborted();
          const root = await ownedRoot(dataDirectory);
          const job = path.join(root, executionId);
          // A fresh directory keeps existing deliverables outside this write's authority.
          await mkdir(job, { mode: 0o700 });
          const staged = path.join(job, '.pending');
          try {
            await writeFile(staged, bytes, { flag: 'wx', mode: 0o600, flush: true });
            task.signal.throwIfAborted();
            await rename(staged, path.join(job, name));
          } catch (error) {
            await unlink(staged).catch((failure: NodeJS.ErrnoException) => {
              if (failure.code !== 'ENOENT') throw failure;
            });
            throw error;
          }
          return json({
            ok: true,
            value: outcome(
              executionId,
              artifactFor(executionId, name, mediaType, bytes.length),
              false,
            ),
          });
        } catch (error) {
          const code =
            error instanceof KernelFault
              ? error.error.code
              : error === task.signal.reason && task.signal.aborted
                ? 'cancelled'
                : error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST'
                  ? 'conflict'
                  : 'unavailable';
          return { ok: false, error: { ...makeError(code) } };
        }
      },
      async reconcile(task, input) {
        const request = object(input);
        const after = request?.['after'];
        if (
          !request ||
          Object.keys(request).some((key) => key !== 'after') ||
          (after !== undefined && (typeof after !== 'string' || !executionIdPattern.test(after)))
        )
          return { ok: false, error: { ...makeError('invalid-input') } };
        task.signal.throwIfAborted();
        const root = await ownedRoot(dataDirectory);
        const ids = (await readdir(root, { withFileTypes: true }))
          .filter(
            (entry) =>
              entry.isDirectory() &&
              executionIdPattern.test(entry.name) &&
              (after === undefined || entry.name > after),
          )
          .map((entry) => entry.name)
          .sort();
        const receipts: CloudReconcileResult['receipts'] = [];
        for (const executionId of ids.slice(0, pageSize)) {
          task.signal.throwIfAborted();
          const artifact = await publishedArtifact(root, executionId);
          if (artifact)
            receipts.push({ executionId, result: outcome(executionId, artifact, true) });
        }
        return json({
          ok: true,
          value: { receipts, nextCursor: ids[pageSize] ? ids[pageSize - 1] : null },
        });
      },
    });
  },
});
