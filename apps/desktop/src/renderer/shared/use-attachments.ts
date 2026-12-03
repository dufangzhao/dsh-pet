/**
 * 待发送附件：本地缩略图、上传状态和 materialIds 的唯一所有者。
 *
 * 生命周期三条硬约束：
 * - `URL.createObjectURL` 建出来的地址只在芯片存在期间有效，移除、换代与卸载都必须 revoke；
 * - 只有全部附件 ready 才允许发送，上传中或失败都不假装成功；
 * - 附件属于添加它的那条连接：换连接后，旧文件既不能再上传到新连接，旧回执也不能写进新列表。
 */
import { makeError } from '@pet/contracts';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import {
  attachmentKind,
  imageUnsupportedWarning,
  shouldWarnImageUnsupported,
  validateAttachment,
  type AttachmentCandidate,
  type AttachmentKind,
} from './attachment-rules.js';
import { errorText } from './companion-state.js';
import type { CompanionAgentView } from './use-companion.js';

export type AttachmentStatus = 'uploading' | 'ready' | 'failed';

export interface AttachmentItem {
  readonly id: string;
  readonly name: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly kind: AttachmentKind;
  readonly previewUrl: string | null;
  readonly status: AttachmentStatus;
  readonly materialId: string | null;
  readonly error: string | null;
}

export interface AttachmentsView {
  readonly items: readonly AttachmentItem[];
  /** 最近一条被拒绝的附件原因；下一次成功添加时清掉。 */
  readonly alerts: string | null;
  /** 当前模型读不到图片时的诚实提示；没有图片或模型支持图片时为 null。 */
  readonly warning: string | null;
  /** 上传中或失败：此时不允许发送。 */
  readonly blocked: boolean;
  /** 已上传成功、可以直接放进 materialIds 的 id。 */
  readonly readyIds: readonly string[];
  add(files: readonly File[]): void;
  remove(id: string): void;
  retry(id: string): void;
  clear(): void;
}

/** 一次上传在发起时捕获的全部上下文：之后连接怎么变都不改它。 */
interface UploadCapture {
  readonly connectionId: string | null;
  readonly generation: number;
  readonly upload: CompanionAgentView['uploadMaterial'];
}

function createPreview(file: File): string | null {
  return typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
}

interface AttachmentState {
  readonly connectionId: string | null;
  readonly items: readonly AttachmentItem[];
  readonly alerts: string | null;
}

const EMPTY_ITEMS: readonly AttachmentItem[] = [];

export function useAttachments(
  companion: Pick<CompanionAgentView, 'uploadMaterial'>,
  options: {
    readonly connectionId: string | null;
    readonly supportsImages: boolean;
    readonly modelLabel: string;
  },
): AttachmentsView {
  const { connectionId } = options;
  const [state, setState] = useState<AttachmentState>({
    connectionId,
    items: EMPTY_ITEMS,
    alerts: null,
  });
  const items = state.connectionId === connectionId ? state.items : EMPTY_ITEMS;
  const alerts = state.connectionId === connectionId ? state.alerts : null;
  const files = useRef(
    new Map<
      string,
      {
        file: File;
        previewUrl: string | null;
        connectionId: string | null;
        generation: number;
      }
    >(),
  );
  const counter = useRef(0);
  const alive = useRef(false);
  const generation = useRef(0);
  const activeConnection = useRef(connectionId);

  const releaseAll = useCallback((): void => {
    for (const { previewUrl } of files.current.values()) {
      if (previewUrl !== null) URL.revokeObjectURL(previewUrl);
    }
    files.current.clear();
  }, []);

  useLayoutEffect(() => {
    activeConnection.current = connectionId;
    alive.current = true;
    setState((current) =>
      current.connectionId === connectionId
        ? current
        : { connectionId, items: EMPTY_ITEMS, alerts: null },
    );
    return () => {
      alive.current = false;
      generation.current += 1;
      releaseAll();
    };
  }, [connectionId, releaseAll]);

  const send = useCallback(
    async (id: string, file: File, captured: UploadCapture): Promise<void> => {
      // 上传与回执各校验一次：中间任何一次换代都让这次上传失去意义。
      const current = (): boolean =>
        alive.current &&
        generation.current === captured.generation &&
        activeConnection.current === captured.connectionId;
      let result: Awaited<ReturnType<CompanionAgentView['uploadMaterial']>>;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!current()) return;
        result = await captured.upload({
          name: file.name,
          mediaType: file.type === '' ? 'application/octet-stream' : file.type,
          bytes,
        });
      } catch {
        result = { ok: false, error: makeError('network') };
      }
      if (!current()) return;
      setState((existing) => ({
        ...existing,
        items: existing.items.map((item) =>
          item.id !== id
            ? item
            : result.ok
              ? { ...item, status: 'ready', materialId: result.value.id, error: null }
              : {
                  ...item,
                  status: 'failed',
                  materialId: null,
                  error: errorText(result.error) ?? '上传失败。',
                },
        ),
      }));
    },
    [],
  );

  const add = useCallback(
    (picked: readonly File[]): void => {
      if (!alive.current || activeConnection.current !== connectionId) return;
      const captured: UploadCapture = {
        connectionId,
        generation: generation.current,
        upload: companion.uploadMaterial,
      };
      const accepted: { item: AttachmentItem; file: File }[] = [];
      let rejection: string | null = null;
      const existing: AttachmentCandidate[] = [...items];
      for (const file of picked) {
        const candidate = {
          name: file.name,
          mediaType: file.type === '' ? 'application/octet-stream' : file.type,
          sizeBytes: file.size,
        };
        const problem = validateAttachment(candidate, existing);
        if (problem !== null) {
          rejection = problem.message;
          continue;
        }
        const id = `a${(counter.current += 1)}`;
        const previewUrl =
          attachmentKind(candidate.mediaType) === 'image' ? createPreview(file) : null;
        const item: AttachmentItem = {
          id,
          name: candidate.name,
          mediaType: candidate.mediaType,
          sizeBytes: candidate.sizeBytes,
          kind: attachmentKind(candidate.mediaType),
          previewUrl,
          status: 'uploading',
          materialId: null,
          error: null,
        };
        files.current.set(id, { file, previewUrl, connectionId, generation: captured.generation });
        existing.push(candidate);
        accepted.push({ item, file });
      }
      if (accepted.length === 0 && rejection === null) return;
      setState((current) => ({
        connectionId,
        items: [
          ...(current.connectionId === connectionId ? current.items : EMPTY_ITEMS),
          ...accepted.map((entry) => entry.item),
        ],
        alerts: rejection,
      }));
      for (const entry of accepted) void send(entry.item.id, entry.file, captured);
    },
    [companion.uploadMaterial, connectionId, items, send],
  );

  const remove = useCallback((id: string): void => {
    const entry = files.current.get(id);
    if (entry === undefined) return;
    if (entry.previewUrl !== null) URL.revokeObjectURL(entry.previewUrl);
    files.current.delete(id);
    setState((current) => ({
      ...current,
      items: current.items.filter((item) => item.id !== id),
    }));
  }, []);

  const retry = useCallback(
    (id: string): void => {
      const entry = files.current.get(id);
      if (
        !alive.current ||
        activeConnection.current !== connectionId ||
        entry?.connectionId !== connectionId ||
        entry.generation !== generation.current
      )
        return;
      setState((current) => ({
        ...current,
        items: current.items.map((item) =>
          item.id === id ? { ...item, status: 'uploading', materialId: null, error: null } : item,
        ),
      }));
      void send(id, entry.file, { ...entry, upload: companion.uploadMaterial });
    },
    [companion.uploadMaterial, connectionId, send],
  );

  const clear = useCallback((): void => {
    if (!alive.current || activeConnection.current !== connectionId) return;
    generation.current += 1;
    releaseAll();
    setState({ connectionId, items: EMPTY_ITEMS, alerts: null });
  }, [connectionId, releaseAll]);

  const hasImages = items.some((item) => item.kind === 'image');
  return {
    items,
    alerts,
    warning: shouldWarnImageUnsupported(hasImages, options.supportsImages)
      ? imageUnsupportedWarning(options.modelLabel)
      : null,
    blocked: items.some((item) => item.status !== 'ready'),
    readyIds: items.flatMap((item) => (item.materialId === null ? [] : [item.materialId])),
    add,
    remove,
    retry,
    clear,
  };
}
