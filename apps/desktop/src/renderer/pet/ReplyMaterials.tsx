/**
 * 回复自带的附件：只认消息里真实存在的 CompanionMaterialRef。
 *
 * 气泡里只放一行一个附件（真文件名 + 真实大小 + 保存），不做「猜文件」：
 * 名字、大小、可保存的 id 全部来自回复本身，正文里写了什么文件都不影响这里。
 * 保存走与设置台同一份原生另存（主进程下载、限额、原子落盘），渲染层不碰字节。
 *
 * 挂载身份由父组件用「回复 id + 连接代次」的 key 决定：换回复或换连接就整块重挂，
 * 旧实例卸载后 await 回来的结果不再写任何反馈。
 */
import {
  errorMessage,
  type CompanionMaterialRef,
  type Result,
  type DesktopArtifactSave,
} from '@pet/contracts';
import { useEffect, useRef, useState } from 'react';

import { sizeLabel } from '../shared/companion-state.js';
import { PET_COPY } from './copy.js';

export interface ReplyMaterialsProps {
  /** 回复正文之外单独挂的材料（不含文本文档那一份）。 */
  materials: readonly CompanionMaterialRef[];
  /** 长回复被收成文本材料时，那一份就是正文本身，也要能保存。 */
  document: CompanionMaterialRef | null;
  save(materialId: string): Promise<Result<DesktopArtifactSave>>;
  onGeometryChange?(): void;
}

interface RowState {
  readonly busy: boolean;
  readonly message: string | null;
  readonly failed: boolean;
}

const IDLE: RowState = { busy: false, message: null, failed: false };

export function ReplyMaterials({
  materials,
  document,
  save,
  onGeometryChange,
}: ReplyMaterialsProps): React.JSX.Element | null {
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const items =
    document === null
      ? materials
      : [...materials.filter((item) => item.id !== document.id), document];
  if (items.length === 0) return null;

  const setRow = (id: string, state: RowState): void => {
    if (!alive.current) return;
    setRows((current) => ({ ...current, [id]: state }));
    onGeometryChange?.();
  };

  const run = async (material: CompanionMaterialRef): Promise<void> => {
    setRow(material.id, { busy: true, message: null, failed: false });
    const result = await save(material.id);
    if (!alive.current) return;
    if (!result.ok) {
      setRow(material.id, {
        busy: false,
        message: PET_COPY.replyMaterialSaveFailed(errorMessage(result.error)),
        failed: true,
      });
      return;
    }
    setRow(material.id, {
      busy: false,
      failed: false,
      message:
        result.value.status === 'saved'
          ? PET_COPY.replyMaterialSaved(result.value.name, sizeLabel(result.value.sizeBytes))
          : PET_COPY.replyMaterialCancelled,
    });
  };

  return (
    <ul className="pet-bubble__materials" data-testid="pet-reply-materials">
      {items.map((item) => {
        const row = rows[item.id] ?? IDLE;
        return (
          <li
            className="pet-bubble__material"
            key={item.id}
            data-testid={`pet-material-${item.id}`}
          >
            <button
              type="button"
              className="pet-bubble__material-save"
              data-pet-hit
              aria-busy={row.busy}
              aria-disabled={row.busy}
              title={PET_COPY.replyMaterialSaveTitle(item.name)}
              onClick={() => {
                if (row.busy) return;
                void run(item);
              }}
            >
              <span className="pet-bubble__material-name">{item.name}</span>
              <span className="pet-bubble__material-size">{sizeLabel(item.sizeBytes)}</span>
            </button>
            {row.message === null ? null : (
              <span
                className="pet-bubble__material-note"
                data-failed={row.failed}
                role={row.failed ? 'alert' : 'status'}
              >
                {row.message}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
