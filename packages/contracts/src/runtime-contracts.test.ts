import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  AgentAuditPage,
  AgentPermissionPolicyView,
  CompanionImageCatalog,
  CompanionModelCredentialCommand,
  CompanionModelView,
  CompanionPetInteractionCommand,
  DeploymentChoice,
  DesktopCompanionAgentBridge,
  DesktopCompanionBridge,
  DesktopCompanionState,
  DesktopCompanionTarget,
  DesktopWorkspaceSetupCompletion,
  Result,
} from './index.js';
import { errorMessage, makeError, KERNEL_ERROR_CODES, RETRYABLE_BY_DEFAULT } from './errors.js';
import { LIFECYCLE_STATE_POLICY, PLUGIN_LIFECYCLE_STATES } from './lifecycle.js';
import {
  MVP_CAPABILITIES,
  capabilityMajor,
  isSameCapability,
  parseCapabilityId,
} from './capability.js';
import {
  acceptChunk,
  canAcceptChunk,
  emptyStreamBudget,
  MEDIA_MAX_CHUNK_BYTES,
  MEDIA_MAX_CHUNKS_PER_STREAM,
  MEDIA_MAX_STREAM_BYTES,
} from './media.js';
import { isTerminalTaskState, isTerminalTaskEventKind, TASK_STATES } from './task.js';
import { isSettingsOpenRequest, isSettingsSectionOpenRequest } from './console.js';
import {
  validateCompanionMessageCommand,
  validateCompanionPetInteractionCommand,
  validateDesktopMaterialUpload,
  validateDesktopMaterialUploadMetadata,
  validateDesktopWorkspacePickRequest,
} from './validation/index.js';

describe('fixed error taxonomy', () => {
  it('derives a fixed message key and never stores free text', () => {
    const error = makeError('network');
    expect(error).toEqual({ code: 'network', messageKey: 'errors.network', retryable: true });
    expect(Object.keys(error).sort()).toEqual(['code', 'messageKey', 'retryable']);
  });

  it('defaults retryability from the fixed table', () => {
    for (const code of KERNEL_ERROR_CODES) {
      expect(makeError(code).retryable).toBe(RETRYABLE_BY_DEFAULT[code]);
    }
  });

  it('collapses an unknown code to internal', () => {
    const error = makeError('totally-made-up' as never);
    expect(error.code).toBe('internal');
    expect(error.messageKey).toBe('errors.internal');
  });

  it('returns fixed display copy per code', () => {
    for (const code of KERNEL_ERROR_CODES) {
      const message = errorMessage(makeError(code));
      expect(typeof message).toBe('string');
      expect(message.length).toBeGreaterThan(0);
    }
    expect(new Set(KERNEL_ERROR_CODES.map((c) => errorMessage(makeError(c)))).size).toBe(
      KERNEL_ERROR_CODES.length,
    );
  });
});

describe('lifecycle policy table', () => {
  it('accepts tasks only in active', () => {
    for (const state of PLUGIN_LIFECYCLE_STATES) {
      expect(LIFECYCLE_STATE_POLICY[state].acceptsTasks).toBe(state === 'active');
    }
  });

  it('hides contributions in rejected, disabled, activating, deactivating and pending_restart', () => {
    const hidden = PLUGIN_LIFECYCLE_STATES.filter(
      (state) => !LIFECYCLE_STATE_POLICY[state].showsContributions,
    );
    expect(hidden.sort()).toEqual(
      ['activating', 'deactivating', 'disabled', 'pending_restart', 'rejected'].sort(),
    );
  });
});

describe('capability identifiers', () => {
  it('lists the frozen M1 capabilities', () => {
    expect([...MVP_CAPABILITIES]).toEqual([
      'input.talkKey@1',
      'audio.capture@1',
      'speech.asr@1',
      'llm.chat@1',
      'chat.session@1',
      'avatar.render@1',
    ]);
  });

  it('parses a capability identifier', () => {
    expect(parseCapabilityId('speech.asr@1')).toEqual({ domain: 'speech', name: 'asr', major: 1 });
  });

  it.each([
    'speech',
    'speech.asr',
    'speech.asr@0',
    'Speech.asr@1',
    'speech..asr@1',
    'speech.asr@x',
  ])('rejects malformed capability %s', (value) => {
    expect(parseCapabilityId(value)).toBeNull();
    expect(capabilityMajor(value)).toBeNull();
  });

  it('compares capabilities by contract major version', () => {
    expect(isSameCapability('speech.asr@1', 'speech.asr@1')).toBe(true);
    expect(isSameCapability('speech.asr@1', 'speech.asr@2')).toBe(false);
    expect(isSameCapability('speech.asr@1', 'audio.capture@1')).toBe(false);
  });
});

describe('task states', () => {
  it('treats only the declared terminal states as terminal', () => {
    for (const state of TASK_STATES) {
      expect(isTerminalTaskState(state)).toBe(
        state === 'completed' ||
          state === 'failed' ||
          state === 'cancelled' ||
          state === 'timed-out',
      );
    }
  });

  it('treats completed, failed and cancelled as terminal events', () => {
    expect(isTerminalTaskEventKind('completed')).toBe(true);
    expect(isTerminalTaskEventKind('cancelled')).toBe(true);
    expect(isTerminalTaskEventKind('failed')).toBe(true);
    expect(isTerminalTaskEventKind('data')).toBe(false);
    expect(isTerminalTaskEventKind('progress')).toBe(false);
  });
});

describe('stream budgets', () => {
  it('accepts chunks up to the per-chunk budget', () => {
    expect(canAcceptChunk(emptyStreamBudget(), MEDIA_MAX_CHUNK_BYTES)).toBe(true);
    expect(canAcceptChunk(emptyStreamBudget(), MEDIA_MAX_CHUNK_BYTES + 1)).toBe(false);
  });

  it('refuses more than eight chunks per stream', () => {
    let state = emptyStreamBudget();
    for (let index = 0; index < MEDIA_MAX_CHUNKS_PER_STREAM; index += 1) {
      const next = acceptChunk(state, 1);
      expect(next).not.toBeNull();
      state = next as typeof state;
    }
    expect(acceptChunk(state, 1)).toBeNull();
  });

  it('refuses a chunk that would exceed the per-stream byte budget', () => {
    let state = emptyStreamBudget();
    for (let index = 0; index < MEDIA_MAX_CHUNKS_PER_STREAM; index += 1) {
      state = acceptChunk(state, MEDIA_MAX_CHUNK_BYTES) as typeof state;
    }
    expect(state.bytes).toBe(MEDIA_MAX_CHUNK_BYTES * MEDIA_MAX_CHUNKS_PER_STREAM);
    expect(state.bytes).toBeLessThanOrEqual(MEDIA_MAX_STREAM_BYTES);
    expect(acceptChunk(emptyStreamBudget(), -1)).toBeNull();
    expect(acceptChunk(emptyStreamBudget(), 1.5)).toBeNull();
  });
});

it('accepts legacy text commands and bounds the optional Agent message fields', () => {
  const legacy = { commandId: 'message-1', text: 'Analyze the reference.' };
  const message = { ...legacy, materialIds: ['material-1'], skillHint: 'pet-avatar-creator' };
  expect(validateCompanionMessageCommand(legacy)).toEqual({ ok: true, value: legacy });
  expect(validateCompanionMessageCommand(message)).toEqual({ ok: true, value: message });
  expect(
    validateCompanionMessageCommand({ ...message, materialIds: ['material-1', 'material-1'] }).ok,
  ).toBe(false);
  expect(validateCompanionMessageCommand({ ...message, skillHint: '../skill' }).ok).toBe(false);
  expect(validateCompanionMessageCommand({ ...message, paths: ['/local/file'] }).ok).toBe(false);
});

it('accepts permissions and model destinations and preserves the model section request', () => {
  expect(isSettingsOpenRequest({ view: 'appearance' })).toBe(true);
  expect(isSettingsOpenRequest({ view: 'permissions' })).toBe(true);
  expect(isSettingsOpenRequest({ view: 'start' })).toBe(true);
  expect(isSettingsOpenRequest({ view: 'agent-permissions' })).toBe(false);
  expect(isSettingsOpenRequest({ view: 'model' })).toBe(true);
  expect(isSettingsSectionOpenRequest({ section: 'model' })).toBe(true);
  expect(isSettingsSectionOpenRequest({ section: 'appearance' })).toBe(false);
  expect(isSettingsSectionOpenRequest({ section: 'model', view: 'appearance' })).toBe(false);
  expect(isSettingsOpenRequest({ view: 'permissions', section: 'model' })).toBe(false);
});

it('admits only closed pet interaction commands with coordinates required for move and throw', () => {
  const commandId = 'a'.repeat(116);
  const point = { x: -100000, y: 100000 };
  for (const command of [
    ...(['poke', 'pat', 'grab', 'dizzy'] as const).map((kind) => ({ commandId, kind })),
    { commandId, kind: 'move', ...point },
    { commandId, kind: 'throw', x: 12.6, y: -3.4 },
  ])
    expect(validateCompanionPetInteractionCommand(command)).toEqual({ ok: true, value: command });

  for (const command of [
    { commandId, kind: 'move' },
    { commandId, kind: 'throw', x: 0 },
    { commandId, kind: 'throw', x: 0, y: Infinity },
    { commandId, kind: 'move', x: 100001, y: 0 },
    { commandId, kind: 'move', x: '10', y: 0 },
    { commandId, kind: 'poke', ...point },
    { commandId, kind: 'grab', text: 'forged notice' },
    { commandId, kind: 'unknown' },
    { commandId: `${commandId}x`, kind: 'pat' },
    { commandId: 'a\n', kind: 'pat' },
    { commandId: '', kind: 'pat' },
  ])
    expect(validateCompanionPetInteractionCommand(command)).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });

  expectTypeOf<DesktopCompanionBridge['recordPetInteraction']>().toEqualTypeOf<
    (
      input: DesktopCompanionTarget & { readonly command: CompanionPetInteractionCommand },
    ) => Promise<Result<null>>
  >();
});

it('keeps the desktop setup and Agent bridge additions optional', () => {
  expectTypeOf<Pick<DeploymentChoice, 'pendingLocalWorkspace'>>().toEqualTypeOf<{
    readonly pendingLocalWorkspace?: true;
  }>();
  expectTypeOf<Pick<DesktopCompanionState, 'defaultWorkspacePath'>>().toEqualTypeOf<{
    readonly defaultWorkspacePath?: string;
  }>();
  expectTypeOf<Pick<DesktopCompanionBridge, 'completeLocalWorkspaceSetup'>>().toEqualTypeOf<{
    completeLocalWorkspaceSetup?(
      input: DesktopWorkspaceSetupCompletion,
    ): Promise<Result<DeploymentChoice>>;
  }>();
  expectTypeOf<
    Pick<
      DesktopCompanionAgentBridge,
      'useDefaultWorkspace' | 'writeModelCredential' | 'readAgentAudit' | 'readImageCatalog'
    >
  >().toEqualTypeOf<{
    useDefaultWorkspace?(
      input: DesktopCompanionTarget & { readonly expectedRevision: number },
    ): Promise<Result<AgentPermissionPolicyView>>;
    writeModelCredential?(
      input: DesktopCompanionTarget & { readonly command: CompanionModelCredentialCommand },
    ): Promise<Result<CompanionModelView>>;
    readAgentAudit?(
      input: DesktopCompanionTarget & { readonly cursor?: string | null; readonly limit?: number },
    ): Promise<Result<AgentAuditPage>>;
    readImageCatalog?(input: DesktopCompanionTarget): Promise<Result<CompanionImageCatalog>>;
  }>();
});

it('closes the workspace selection and upload metadata boundaries', () => {
  const pick = { connectionId: 'connection-1', expectedRevision: 0, promptId: 'prompt-1' };
  expect(validateDesktopWorkspacePickRequest(pick).ok).toBe(true);
  expect(validateDesktopWorkspacePickRequest({ ...pick, workspacePath: '/local/path' }).ok).toBe(
    false,
  );
  const metadata = { connectionId: pick.connectionId, name: 'pet.png', mediaType: 'image/png' };
  expect(validateDesktopMaterialUploadMetadata(metadata).ok).toBe(true);
  expect(validateDesktopMaterialUploadMetadata({ ...metadata, name: 'a\u0000b' }).ok).toBe(false);
  expect(validateDesktopMaterialUploadMetadata({ ...metadata, mediaType: 'invalid' }).ok).toBe(
    false,
  );
});

it('validates binary attachment uploads and owns exactly the submitted byte slice', () => {
  const metadata = { connectionId: 'connection-1', name: 'pet.png', mediaType: 'image/png' };
  const original = Uint8Array.of(0, 1, 2, 3);
  const bytes = original.subarray(1, 3);
  const upload = validateDesktopMaterialUpload({ ...metadata, bytes });
  bytes.fill(0);
  expect(upload).toEqual({ ok: true, value: { ...metadata, bytes: Uint8Array.of(1, 2) } });
  expect(validateDesktopMaterialUpload({ ...metadata, bytes: [1, 2] }).ok).toBe(false);
  expect(validateDesktopMaterialUpload({ ...metadata, bytes: new Uint8Array() }).ok).toBe(false);
  expect(
    validateDesktopMaterialUpload({ ...metadata, bytes, localPath: '/local/pet.png' }).ok,
  ).toBe(false);
});
