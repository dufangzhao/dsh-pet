import type {
  ConfigApplyMode,
  ConfigInspection,
  OwnerRef,
  PluginSettingsBridge,
} from '@pet/contracts';
import { useEffect, useRef, useState } from 'react';

import { buildConfigForm, type ConfigNode } from './config-schema.js';
import {
  addItem,
  buildCandidate,
  type ConfigErrors,
  type Draft,
  type DraftPath,
  draftKey,
  initialDraft,
  removeItem,
  replaceAt,
  setPresence,
} from './config-draft.js';
import { CALL_REJECTED, describeError } from './copy.js';

const SAVED = {
  immediate: '已保存。生效方式：立即。',
  reload: '已保存，需要重载插件后生效。',
  restart: '已保存，需要重启后生效。',
  unchanged: '已保存，内容没有变化。',
} as const;

export function savedText(mode: ConfigApplyMode | null): string {
  return mode === null ? SAVED.unchanged : SAVED[mode];
}

export type ConfigBridge = Pick<PluginSettingsBridge, 'inspectConfig' | 'saveConfig'> &
  Partial<Pick<PluginSettingsBridge, 'onChanged'>>;

interface Document {
  inspection: ConfigInspection;
  root: ConfigNode;
  draft: Draft;
  baseline: string;
}

interface EditorState {
  document: Document | null;
  error: string | null;
  errors: ConfigErrors;
  failure: string | null;
  notice: string | null;
  busy: 'read' | 'reload' | 'save' | null;
  conflict: boolean;
}

const INITIAL: EditorState = {
  document: null,
  error: null,
  errors: {},
  failure: null,
  notice: null,
  busy: 'read',
  conflict: false,
};

function fromInspection(inspection: ConfigInspection): Document {
  const root = buildConfigForm(inspection.definition);
  const draft = initialDraft(
    root,
    inspection.snapshot?.data ?? null,
    inspection.definition.defaults,
  );
  return { inspection, root, draft, baseline: draftKey(draft) };
}

function isDirty(document: Document): boolean {
  return draftKey(document.draft) !== document.baseline;
}

function hasSameRevision(previous: ConfigInspection, next: ConfigInspection): boolean {
  return (
    previous.definition.version === next.definition.version &&
    previous.snapshot?.schemaVersion === next.snapshot?.schemaVersion &&
    previous.snapshot?.revision === next.snapshot?.revision
  );
}

function createEditor(bridge: ConfigBridge, owner: OwnerRef, render: (state: EditorState) => void) {
  let state = INITIAL;
  let active = true;
  let readId = 0;
  let pendingRead = false;

  function apply(update: Partial<EditorState>) {
    state = { ...state, ...update };
    render(state);
  }

  async function read(discard = false) {
    if (!active) return;
    if (state.busy === 'save') {
      pendingRead = true;
      return;
    }
    const id = ++readId;
    // Keep the explicit reload intent if an invalidation starts a newer read.
    const replace = discard || state.busy === 'reload';
    apply({ busy: replace ? 'reload' : 'read' });
    try {
      const result = await bridge.inspectConfig(owner);
      if (!active || id !== readId) return;
      if (!result.ok) {
        apply({ busy: null, error: describeError(result.error) });
        return;
      }
      const current = state.document;
      if (!replace && current !== null) {
        if (hasSameRevision(current.inspection, result.value)) {
          apply({ busy: null, error: null });
          return;
        }
        // Use the draft as it is when the reply arrives, including edits made during the read.
        if (isDirty(current)) {
          apply({ busy: null, error: null, conflict: true, notice: null });
          return;
        }
      }
      apply({ ...INITIAL, busy: null, document: fromInspection(result.value) });
    } catch {
      if (active && id === readId) apply({ busy: null, error: CALL_REJECTED });
    }
  }

  function edit(change: (current: Document) => Draft) {
    const current = state.document;
    if (!active || current === null || state.busy === 'save' || state.busy === 'reload') return;
    apply({
      document: { ...current, draft: change(current) },
      errors: {},
      failure: null,
      notice: null,
    });
  }

  async function save() {
    const current = state.document;
    if (!active || current === null || state.busy !== null || state.error || state.conflict) return;
    const candidate = buildCandidate(current.root, current.draft);
    if (!candidate.ok) {
      apply({ errors: candidate.errors, failure: null, notice: null });
      return;
    }
    apply({ errors: {}, failure: null, notice: null, busy: 'save' });
    try {
      const result = await bridge.saveConfig({
        owner,
        expectedRevision: current.inspection.snapshot?.revision ?? 0,
        data: candidate.value,
      });
      if (!active) return;
      if (result.ok) {
        apply({
          document: fromInspection({ ...current.inspection, snapshot: result.value.snapshot }),
          notice: savedText(result.value.changeMode),
        });
      } else if (result.error.code === 'conflict') {
        apply({ conflict: true });
      } else {
        apply({ failure: describeError(result.error) });
      }
    } catch {
      if (active) apply({ failure: CALL_REJECTED });
    } finally {
      if (active) {
        apply({ busy: null });
        // Notifications can precede the write's reply. Re-read against the committed baseline.
        if (pendingRead) {
          pendingRead = false;
          void read();
        }
      }
    }
  }

  return {
    read,
    edit,
    save,
    dispose: () => {
      active = false;
    },
  };
}

export function usePluginConfig(
  { pluginId, instanceId, generation }: OwnerRef,
  bridge: ConfigBridge | null,
) {
  const [state, setState] = useState(INITIAL);
  const editor = useRef<ReturnType<typeof createEditor> | null>(null);
  useEffect(() => {
    setState(INITIAL);
    if (!bridge) return;
    const session = createEditor(bridge, { pluginId, instanceId, generation }, setState);
    editor.current = session;
    const unsubscribe = bridge.onChanged?.(() => void session.read());
    void session.read();
    return () => {
      editor.current = null;
      session.dispose();
      unsubscribe?.();
    };
  }, [bridge, pluginId, instanceId, generation]);

  const current = state.document;
  return {
    available: bridge !== null,
    loading: current === null && state.busy !== null,
    reading: state.busy === 'read' || state.busy === 'reload',
    reloading: state.busy === 'reload',
    error: state.error,
    inspection: current?.inspection ?? null,
    root: current?.root ?? null,
    draft: current?.draft ?? null,
    errors: state.errors,
    failure: state.failure,
    dirty: current !== null && isDirty(current),
    saving: state.busy === 'save',
    conflict: state.conflict,
    notice: state.notice,
    retry: () => void editor.current?.read(),
    reload: () => void editor.current?.read(true),
    update: (path: DraftPath, next: Draft) =>
      editor.current?.edit(({ draft }) => replaceAt(draft, path, next)),
    presence: (path: DraftPath, node: ConfigNode, present: boolean) =>
      editor.current?.edit(({ draft }) => setPresence(draft, path, node, present)),
    addItem: (path: DraftPath) =>
      editor.current?.edit(({ root, draft }) => addItem(root, draft, path)),
    removeItem: (path: DraftPath, index: number) =>
      editor.current?.edit(({ draft }) => removeItem(draft, path, index)),
    save: () => editor.current?.save(),
  };
}
