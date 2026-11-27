/**
 * First-use voice configuration step in the bubble.
 * ASR and TTS are independently enabled, with async test-connection verification.
 * No device capture; reuses daily bubble's microphone/playback for actual recording.
 */
import React, { useState, useEffect } from 'react';
import { VoiceView, SpeechView, VoiceProviderView, SpeechProviderView, VoiceAsrSettings, TtsSettings } from '@pet/contracts';
import { PET_COPY } from './copy';

export interface VoiceSetupStepProps {
  companion: any; // useCompanion hook result
  onContinue: () => void;
  onSkip?: () => void;
}

type Phase = 'config' | 'saving' | 'done' | 'error';

interface AsrState {
  enabled: boolean;
  provider: VoiceProviderView | null;
  selectedModelRef: string | null;
  testStatus: 'idle' | 'testing' | 'passed' | 'failed';
  testError: string | null;
}

interface TtsState {
  enabled: boolean;
  provider: SpeechProviderView | null;
  selectedModelRef: string | null;
  testStatus: 'idle' | 'testing' | 'passed' | 'failed';
  testError: string | null;
}

export function VoiceSetupStep({
  companion,
  onContinue,
  onSkip,
}: VoiceSetupStepProps) {
  const [phase, setPhase] = useState<Phase>('config');
  const [asr, setAsr] = useState<AsrState>({
    enabled: false,
    provider: null,
    selectedModelRef: null,
    testStatus: 'idle',
    testError: null,
  });
  const [tts, setTts] = useState<TtsState>({
    enabled: false,
    provider: null,
    selectedModelRef: null,
    testStatus: 'idle',
    testError: null,
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const connectionId = companion.state?.connectionId || null;

  // Load initial voice/speech state when component mounts
  useEffect(() => {
    const loadVoiceState = async () => {
      if (!connectionId) return;

      try {
        const voiceResult = await (companion.readVoice as (arg: { connectionId: string }) => Promise<any>)({ connectionId });
        if (voiceResult.ok && voiceResult.value?.feature) {
          const provider = voiceResult.value.feature.providers?.find(
            (p: VoiceProviderView) => p.providerRef === 'pet.asr-magpie/magpie'
          );
          setAsr((prev) => ({
            ...prev,
            enabled: voiceResult.value.feature.source === 'ready',
            provider: provider || null,
            selectedModelRef: provider?.settings?.modelRef || null,
          }));
        }
      } catch (e) {
        console.warn('Failed to load voice state:', e);
      }

      try {
        const speechResult = await (companion.readSpeech as (arg: { connectionId: string }) => Promise<any>)({ connectionId });
        if (speechResult.ok && speechResult.value?.feature) {
          const provider = speechResult.value.feature.providers?.find(
            (p: SpeechProviderView) => p.providerRef === 'pet.tts-magpie/magpie'
          );
          setTts((prev) => ({
            ...prev,
            enabled: speechResult.value.feature.source === 'ready',
            provider: provider || null,
            selectedModelRef: provider?.settings?.modelRef || null,
          }));
        }
      } catch (e) {
        console.warn('Failed to load speech state:', e);
      }
    };

    loadVoiceState();
  }, [connectionId, companion]);

  const toggleAsrEnabled = async () => {
    if (!connectionId) return;
    try {
      const result = await (companion.setVoiceEnabled as (arg: any) => Promise<any>)({ connectionId, enabled: !asr.enabled });
      if (result.ok && result.value?.feature) {
        const provider = result.value.feature.providers?.find(
          (p: VoiceProviderView) => p.providerRef === 'pet.asr-magpie/magpie'
        );
        setAsr((prev) => ({
          ...prev,
          enabled: result.value.feature.source === 'ready',
          provider: provider || null,
        }));
        setError(null);
      } else {
        setError(result.error?.message || PET_COPY.firstRunVoiceConfigFailed);
      }
    } catch (e) {
      setError(PET_COPY.firstRunVoiceConfigFailed);
    }
  };

  const toggleTtsEnabled = async () => {
    if (!connectionId) return;
    try {
      const result = await (companion.setSpeechEnabled as (arg: any) => Promise<any>)({ connectionId, enabled: !tts.enabled });
      if (result.ok && result.value?.feature) {
        const provider = result.value.feature.providers?.find(
          (p: SpeechProviderView) => p.providerRef === 'pet.tts-magpie/magpie'
        );
        setTts((prev) => ({
          ...prev,
          enabled: result.value.feature.source === 'ready',
          provider: provider || null,
        }));
        setError(null);
      } else {
        setError(result.error?.message || PET_COPY.firstRunVoiceSaveFailed);
      }
    } catch (e) {
      setError(PET_COPY.firstRunVoiceSaveFailed);
    }
  };

  const handleAsrModelSelect = (modelRef: string) => {
    setAsr((prev) => ({ ...prev, selectedModelRef: modelRef }));
  };

  const handleTtsModelSelect = (modelRef: string) => {
    setTts((prev) => ({ ...prev, selectedModelRef: modelRef }));
  };

  const testAsrConnection = async () => {
    if (!connectionId || !asr.provider) return;
    setAsr((prev) => ({ ...prev, testStatus: 'testing', testError: null }));
    try {
      const result = await (companion.testAsrConnection as (arg: any) => Promise<any>)({
        connectionId,
        providerRef: asr.provider.providerRef,
        bindingId: asr.provider.bindingId,
      });
      if (result.ok) {
        setAsr((prev) => ({ ...prev, testStatus: 'passed', testError: null }));
      } else {
        setAsr((prev) => ({
          ...prev,
          testStatus: 'failed',
          testError: result.error?.message || PET_COPY.firstRunVoiceTestFailed,
        }));
      }
    } catch (e) {
      setAsr((prev) => ({
        ...prev,
        testStatus: 'failed',
        testError: PET_COPY.firstRunVoiceTestFailed,
      }));
    }
  };

  const testTtsConnection = async () => {
    if (!connectionId || !tts.provider) return;
    setTts((prev) => ({ ...prev, testStatus: 'testing', testError: null }));
    try {
      const result = await (companion.testTtsConnection as (arg: any) => Promise<any>)({
        connectionId,
        providerRef: tts.provider.providerRef,
        bindingId: tts.provider.bindingId,
        expectedFeatureRevision: tts.provider.configRevision,
      });
      if (result.ok && result.value?.connectionCheck?.status === 'passed') {
        setTts((prev) => ({ ...prev, testStatus: 'passed', testError: null }));
      } else {
        setTts((prev) => ({
          ...prev,
          testStatus: 'failed',
          testError: result.value?.connectionCheck?.error?.message || PET_COPY.firstRunVoiceTestFailed,
        }));
      }
    } catch (e) {
      setTts((prev) => ({
        ...prev,
        testStatus: 'failed',
        testError: PET_COPY.firstRunVoiceTestFailed,
      }));
    }
  };

  const saveConfiguration = async () => {
    if (!connectionId) return;
    setSaving(true);
    try {
      // Save ASR if enabled and has selected model
      if (asr.enabled && asr.provider && asr.selectedModelRef) {
        const asrResult = await (companion.saveAsrProvider as (arg: any) => Promise<any>)({
          connectionId,
          command: {
            providerRef: asr.provider.providerRef,
            expectedRevision: asr.provider.configRevision,
            settings: {
              ...asr.provider.settings,
              modelRef: asr.selectedModelRef,
            },
          },
        });
        if (!asrResult.ok) {
          setError(asrResult.error?.message || PET_COPY.firstRunVoiceConfigFailed);
          setSaving(false);
          return;
        }
      }

      // Save TTS if enabled and has selected model
      if (tts.enabled && tts.provider && tts.selectedModelRef) {
        const ttsResult = await (companion.saveTtsProvider as (arg: any) => Promise<any>)({
          connectionId,
          command: {
            providerRef: tts.provider.providerRef,
            expectedRevision: tts.provider.configRevision,
            settings: {
              ...tts.provider.settings,
              modelRef: tts.selectedModelRef,
            },
          },
        });
        if (!ttsResult.ok) {
          setError(ttsResult.error?.message || PET_COPY.firstRunVoiceSaveFailed);
          setSaving(false);
          return;
        }
      }

      setSaving(false);
      setPhase('done');
      onContinue();
    } catch (e) {
      setError(PET_COPY.firstRunVoiceConfigFailed);
      setSaving(false);
    }
  };

  const canSave = !saving && (!asr.enabled || asr.selectedModelRef) && (!tts.enabled || tts.selectedModelRef);

  if (phase === 'error') {
    return (
      <div style={{ padding: '16px', textAlign: 'center' }}>
        <p style={{ color: '#d32f2f', marginBottom: '12px' }}>{error || PET_COPY.firstRunVoiceConfigFailed}</p>
        <button onClick={() => { setPhase('config'); setError(null); }}>
          {PET_COPY.firstRunVoiceRetry || 'Retry'}
        </button>
      </div>
    );
  }

  return (
    <div style={{ padding: '16px', fontSize: '14px' }}>
      <h3>{PET_COPY.firstRunVoiceAsk}</h3>

      {/* ASR Configuration */}
      <div style={{ marginBottom: '16px', borderBottom: '1px solid #e0e0e0', paddingBottom: '12px' }}>
        <label style={{ display: 'flex', alignItems: 'center', marginBottom: '8px', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={asr.enabled}
            onChange={toggleAsrEnabled}
            disabled={saving}
            style={{ marginRight: '8px' }}
          />
          <span>{PET_COPY.firstRunVoiceAsrEnable || 'Enable Speech Recognition'}</span>
        </label>
        {asr.enabled && asr.provider && (
          <div style={{ marginLeft: '24px' }}>
            <div style={{ marginBottom: '8px' }}>
              <label>
                {PET_COPY.firstRunVoiceModel || 'Model'}
                <select
                  value={asr.selectedModelRef || ''}
                  onChange={(e) => handleAsrModelSelect(e.target.value)}
                  disabled={saving || asr.testStatus === 'testing'}
                  style={{ marginLeft: '8px', padding: '4px' }}
                >
                  <option value="">Select model...</option>
                  {asr.provider.settings?.modelRef && (
                    <option value={asr.provider.settings.modelRef}>{asr.provider.settings.modelRef}</option>
                  )}
                </select>
              </label>
            </div>
            <button
              onClick={testAsrConnection}
              disabled={saving || !asr.selectedModelRef || asr.testStatus === 'testing'}
              style={{ marginRight: '8px', padding: '4px 12px' }}
            >
              {asr.testStatus === 'testing'
                ? PET_COPY.firstRunVoiceTestConnection || 'Testing...'
                : PET_COPY.firstRunVoiceTestConnection || 'Test Connection'}
            </button>
            {asr.testStatus === 'passed' && <span style={{ color: '#388e3c' }}>✓ {PET_COPY.firstRunVoiceTestPassed || 'Connected'}</span>}
            {asr.testStatus === 'failed' && <span style={{ color: '#d32f2f' }}>✗ {asr.testError || PET_COPY.firstRunVoiceTestFailed}</span>}
          </div>
        )}
      </div>

      {/* TTS Configuration */}
      <div style={{ marginBottom: '16px' }}>
        <label style={{ display: 'flex', alignItems: 'center', marginBottom: '8px', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={tts.enabled}
            onChange={toggleTtsEnabled}
            disabled={saving}
            style={{ marginRight: '8px' }}
          />
          <span>{PET_COPY.firstRunVoiceTtsEnable || 'Enable Text-to-Speech'}</span>
        </label>
        {tts.enabled && tts.provider && (
          <div style={{ marginLeft: '24px' }}>
            <div style={{ marginBottom: '8px' }}>
              <label>
                {PET_COPY.firstRunVoiceModel || 'Model'}
                <select
                  value={tts.selectedModelRef || ''}
                  onChange={(e) => handleTtsModelSelect(e.target.value)}
                  disabled={saving || tts.testStatus === 'testing'}
                  style={{ marginLeft: '8px', padding: '4px' }}
                >
                  <option value="">Select model...</option>
                  {tts.provider.settings?.modelRef && (
                    <option value={tts.provider.settings.modelRef}>{tts.provider.settings.modelRef}</option>
                  )}
                </select>
              </label>
            </div>
            <button
              onClick={testTtsConnection}
              disabled={saving || !tts.selectedModelRef || tts.testStatus === 'testing'}
              style={{ marginRight: '8px', padding: '4px 12px' }}
            >
              {tts.testStatus === 'testing'
                ? PET_COPY.firstRunVoiceTestConnection || 'Testing...'
                : PET_COPY.firstRunVoiceTestConnection || 'Test Connection'}
            </button>
            {tts.testStatus === 'passed' && <span style={{ color: '#388e3c' }}>✓ {PET_COPY.firstRunVoiceTestPassed || 'Connected'}</span>}
            {tts.testStatus === 'failed' && <span style={{ color: '#d32f2f' }}>✗ {tts.testError || PET_COPY.firstRunVoiceTestFailed}</span>}
          </div>
        )}
      </div>

      {error && (
        <div style={{ color: '#d32f2f', marginBottom: '12px', padding: '8px', backgroundColor: '#ffebee', borderRadius: '4px' }}>
          {error}
        </div>
      )}

      <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '16px' }}>
        {onSkip && (
          <button onClick={onSkip} disabled={saving}>
            {PET_COPY.firstRunVoiceSkip || 'Skip'}
          </button>
        )}
        <button onClick={saveConfiguration} disabled={!canSave} style={{ padding: '8px 16px' }}>
          {saving ? (PET_COPY.firstRunVoiceSaving || 'Saving...') : (PET_COPY.firstRunVoiceSave || 'Save')}
        </button>
      </div>
    </div>
  );
}
