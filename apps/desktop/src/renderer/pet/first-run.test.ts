import { makeError, type DesktopCompanionState } from '@pet/contracts';
import { describe, expect, it } from 'vitest';

import { initialDesktopCompanionState } from '../console/test-state.js';
import { PET_COPY } from './copy.js';
import {
  firstRunDismissible,
  firstRunView,
  type FirstRunInput,
  type RemoteReceipt,
} from './first-run.js';

const state = (over: Partial<DesktopCompanionState> = {}): DesktopCompanionState => ({
  ...initialDesktopCompanionState(),
  source: 'ready',
  ...over,
});

const input = (over: Partial<FirstRunInput> = {}): FirstRunInput => ({
  step: 'ask',
  state: state(),
  saving: null,
  submitting: false,
  saveError: null,
  connectError: null,
  remoteReceipt: null,
  addressConflict: false,
  ...over,
});

const running = { phase: 'running', error: null } as const;
const receipt: RemoteReceipt = {
  baseUrl: 'https://agent.example.test',
  configRevision: 2,
  connectionId: 'remote-2',
};

function remoteState(over: Partial<DesktopCompanionState> = {}): DesktopCompanionState {
  return state({ ...receipt, mode: 'remote', phase: 'live', ...over });
}

describe('firstRunView', () => {
  it('offers both choices and keeps them disabled while Main saves the answer', () => {
    const view = firstRunView(input());
    expect(view.text).toBe(PET_COPY.deploymentQuestion);
    expect(view.choices.map((choice) => choice.label)).toEqual([
      PET_COPY.deploymentLocal,
      PET_COPY.deploymentRemote,
    ]);
    expect(view.form).toBeUndefined();

    const saving = firstRunView(input({ saving: 'remote' }));
    expect(saving.text).toBe(PET_COPY.firstRunSaving);
    expect(saving.choices).toMatchObject([
      { action: 'local', disabled: true },
      { action: 'remote', disabled: true, busy: true },
    ]);
    expect(saving.form).toBeUndefined();
  });

  it('shows local progress until the owned connection is live', () => {
    const starting = firstRunView(input({ step: 'local', state: remoteState() }));
    expect(starting.text).toBe(PET_COPY.firstRunLocalStarting);
    expect(starting.choices).toHaveLength(0);

    const connecting = firstRunView(
      input({ step: 'local', state: remoteState({ localAgent: running }) }),
    );
    expect(connecting.text).toBe(PET_COPY.firstRunLocalConnecting);
    expect(connecting.choices).toHaveLength(0);

    const live = firstRunView(
      input({ step: 'local', state: remoteState({ mode: 'local-host', localAgent: running }) }),
    );
    expect(live.text).toBe(PET_COPY.firstRunLocalLive);
    expect(live.choices.map((choice) => choice.action)).toEqual(['continue']);
  });

  it('keeps the voice step on the local service instead of a bare Continue', () => {
    const starting = firstRunView(input({ step: 'voice', state: remoteState() }));
    expect(starting.text).toBe(PET_COPY.firstRunLocalStarting);
    expect(starting.choices).toHaveLength(0);

    const failed = firstRunView(
      input({
        step: 'voice',
        state: remoteState({
          phase: 'offline',
          localAgent: { phase: 'failed', failureStage: 'start', error: makeError('unavailable') },
        }),
      }),
    );
    expect(failed.text).toBe(PET_COPY.firstRunLocalFailedStart);
    expect(failed.choices.map((choice) => choice.action)).toEqual(['local', 'remote']);
  });

  it.each([
    ['start', PET_COPY.firstRunLocalFailedStart],
    ['connect', PET_COPY.firstRunLocalFailedConnect],
  ] as const)(
    'shows a local %s failure even with the previous remote projection',
    (stage, text) => {
      const view = firstRunView(
        input({
          step: 'local',
          state: remoteState({
            phase: 'offline',
            localAgent: { phase: 'failed', failureStage: stage, error: makeError('unavailable') },
          }),
        }),
      );
      expect(view.text).toBe(text);
      expect(view.tone).toBe('error');
      expect(view.choices).toMatchObject([
        { action: 'local', label: PET_COPY.firstRunRetryLocal },
        { action: 'remote' },
      ]);
      expect(view.error).toBeTruthy();
    },
  );

  it('routes a still-running local service through the local choice to reconnect', () => {
    const view = firstRunView(
      input({
        step: 'local',
        state: remoteState({ mode: 'local-host', phase: 'offline', localAgent: running }),
      }),
    );
    expect(view.text).toBe(PET_COPY.firstRunLocalFailedConnect);
    expect(view.choices).toMatchObject([
      { action: 'local', label: PET_COPY.firstRunReconnect },
      { action: 'remote' },
    ]);
  });

  it('keeps the remote form ready for retry after the matching connection refuses its token', () => {
    const view = firstRunView(
      input({
        step: 'remote',
        remoteReceipt: receipt,
        state: remoteState({ phase: 'offline', error: makeError('auth-failed') }),
      }),
    );
    expect(view.text).toBe(PET_COPY.firstRunRemoteFailed);
    expect(view.form).toEqual({ busy: false, error: PET_COPY.firstRunAuthFailed });
    expect(view.choices.map((choice) => choice.action)).toEqual(['local']);
  });

  it.each([
    ['address', { baseUrl: 'https://other.example.test' }],
    ['revision', { configRevision: 3 }],
    ['connection ID', { connectionId: 'remote-3' }],
    ['mode', { mode: 'local-host' }],
  ] satisfies [string, Partial<DesktopCompanionState>][])(
    'keeps Continue hidden when the live %s differs from the receipt',
    (_, other) => {
      const view = firstRunView(
        input({ step: 'remote', remoteReceipt: receipt, state: remoteState(other) }),
      );
      expect(view.form).toBeDefined();
      expect(view.choices.map((choice) => choice.action)).not.toContain('continue');
    },
  );

  it('offers Continue only for a matching remote live projection after the request settles', () => {
    const current = { step: 'remote', state: remoteState() } as const;
    expect(firstRunView(input(current)).form).toBeDefined();
    const pending = firstRunView(input({ ...current, remoteReceipt: receipt, submitting: true }));
    expect(pending.form).toEqual({ busy: true, error: null });
    expect(pending.choices).toHaveLength(0);
    const live = firstRunView(input({ ...current, remoteReceipt: receipt }));
    expect(live.text).toBe(PET_COPY.firstRunRemoteLive);
    expect(live.form).toBeUndefined();
    expect(live.choices.map((choice) => choice.action)).toEqual(['continue']);
  });
});

describe('firstRunDismissible', () => {
  it('keeps the unanswered deployment question from being closed', () => {
    expect(firstRunDismissible('ask')).toBe(false);
    expect(firstRunDismissible('local')).toBe(true);
    expect(firstRunDismissible('remote')).toBe(true);
    expect(firstRunDismissible('voice')).toBe(true);
  });
});
