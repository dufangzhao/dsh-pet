import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createFixtureModelClient } from '@pet/companion-runtime';
import type { ResponseClient } from '@pet/harness-cortico';
import { expect, it, vi } from 'vitest';
import { createCompanionService } from './service.js';

const token = 'windows-document-work-fixture-owner-token';
const filename = '验收记录.md';
const document = '# 验收记录\n\n- 桌宠创建文档\n- 重启后读取原件\n';

async function documentModel(): Promise<ResponseClient> {
  const native = createFixtureModelClient();
  // Import only the native value so the fixture uses the installed generation contract.
  const modulePath = 'cortico/core/generation.ts';
  const { unknownMeters } = (await import(modulePath)) as { unknownMeters(): unknown };
  let submitted = false;
  return {
    async respond(request, options) {
      const generation = await native.respond(request, options);
      const output: typeof generation.response.output = [];
      if (
        !submitted &&
        request.tools?.some((tool) => tool.type === 'function' && tool.name === 'start_work')
      ) {
        const event = Array.isArray(request.input)
          ? request.input
              .flatMap((item) => {
                if (item.type !== 'message' || !Array.isArray(item.content)) return [];
                return item.content.flatMap((part) =>
                  part.type === 'input_text' ? [part.text] : [],
                );
              })
              .find((text) => text.includes('"source":"companion.service"'))
          : undefined;
        if (!event) throw new Error('No input delivered to Cortico');
        const { id: inputId } = JSON.parse(event) as { id: string };
        output.push({
          type: 'function_call',
          id: 'item-document',
          call_id: 'call-document',
          name: 'start_work',
          arguments: JSON.stringify({
            inputId,
            title: '生成验收记录',
            document: { path: filename, content: document },
          }),
          status: 'completed',
        });
        submitted = true;
      }
      return {
        ...generation,
        response: { ...generation.response, output },
        attempts: [
          {
            id: 'document-attempt',
            generationId: generation.response.id,
            ordinal: 1,
            origin: generation.origin,
            startedAt: new Date().toISOString(),
            elapsedMs: 0,
            requestId: null,
            responseId: generation.response.id,
            outcome: 'completed',
            status: 200,
            serviceTier: null,
            meters: unknownMeters(),
            charges: [],
          },
        ],
      };
    },
  };
}

it.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'runs Windows desktop document work through Cortico and keeps the receipt and original bytes after restart',
  async () => {
    const root = await realpath(tmpdir());
    const dataDirectory = await realpath(
      await mkdtemp(path.join(root, 'companion-document-work-')),
    );
    if (
      path.dirname(dataDirectory) !== root ||
      !path.basename(dataDirectory).startsWith('companion-document-work-')
    )
      throw new Error('Unexpected fixture cleanup directory');
    const local = { dataDirectory, token, port: 0 };
    const desktop = { ...local, desktopOwned: true };
    const headers = { Authorization: `Bearer ${token}` };
    const submit = (url: string) =>
      fetch(`${url}/api/messages`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ commandId: 'document-work', text: `请生成 ${filename} 供我下载。` }),
      });
    let service: Awaited<ReturnType<typeof createCompanionService>> | undefined;
    try {
      service = await createCompanionService({ ...local, mode: 'scripted' });
      const legacy = await service.runtime.snapshot();
      expect(legacy.agent.mode).toBe('scripted');
      await service.close();

      service = await createCompanionService(desktop);
      const unconfigured = await service.runtime.snapshot();
      expect(unconfigured.agent).toMatchObject({
        id: legacy.agent.id,
        mode: 'model',
        status: 'unavailable',
      });
      expect(unconfigured.model).toMatchObject({ enabled: false, error: { code: 'not-ready' } });
      const unavailable = await submit(service.url);
      expect(unavailable.status).toBe(503);
      expect(await unavailable.json()).toMatchObject({ ok: false, error: { code: 'not-ready' } });
      await service.close();

      const controlled = { ...desktop, model: 'controlled', client: await documentModel() };
      const working = (service = await createCompanionService(controlled));
      const response = await submit(working.url);
      expect(response.status).toBe(202);
      expect(await response.json()).toMatchObject({ ok: true, value: { status: 'accepted' } });
      await vi.waitFor(
        async () => {
          const snapshot = await working.runtime.snapshot();
          expect(snapshot.tasks[0]).toMatchObject({
            title: '生成验收记录',
            status: 'completed',
            exitCode: 0,
            artifacts: [
              {
                name: filename,
                mediaType: 'text/markdown',
                sizeBytes: Buffer.byteLength(document),
              },
            ],
          });
        },
        { timeout: 8000 },
      );
      const task = (await working.runtime.snapshot()).tasks[0]!;
      const artifact = task.artifacts[0]!;
      await working.close();

      service = await createCompanionService(controlled);
      const recovered = await service.runtime.snapshot();
      expect(recovered.agent.id).toBe(legacy.agent.id);
      expect(recovered.tasks).toContainEqual(task);
      const duplicate = await submit(service.url);
      expect(duplicate.status).toBe(202);
      expect(await duplicate.json()).toMatchObject({ ok: true, value: { status: 'duplicate' } });
      const download = await fetch(`${service.url}/api/artifacts/${artifact.id}`, { headers });
      expect(download.status).toBe(200);
      expect(download.headers.get('content-type')).toBe('text/markdown');
      expect(download.headers.get('content-disposition')).toBe(
        `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      );
      expect(Buffer.from(await download.arrayBuffer())).toEqual(Buffer.from(document, 'utf8'));
    } finally {
      await service?.close();
      await rm(dataDirectory, { recursive: true });
    }
  },
  40_000,
);
