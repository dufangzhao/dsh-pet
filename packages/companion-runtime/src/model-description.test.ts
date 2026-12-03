import { describe, expect, it } from 'vitest';
import {
  parseResponsesConnectionSettings,
  validateModelConnectionDescription,
} from './model-description.js';

const fixture = {
  label: 'Fixture',
  synthetic: true,
  settings: null,
  model: 'fixture/model',
  credentialRequired: false,
  credentialWritable: false,
};
const manual = { providers: [], activeProviderId: null, activeModelId: null };

describe('model connection descriptions', () => {
  it('preserves the legacy description and explicit nullable manual field', () => {
    expect(validateModelConnectionDescription(fixture)).toEqual(fixture);
    expect(validateModelConnectionDescription({ ...fixture, manual: null })).toEqual({
      ...fixture,
      manual: null,
    });
  });

  it('rebuilds validated manual settings and optional capabilities', () => {
    const capabilities = {
      contextWindow: 8192,
      maxOutputTokens: 4096,
      supportsImages: false,
      supportsImageGeneration: true,
    };
    const input = { ...fixture, manual, capabilities };
    const checked = validateModelConnectionDescription(input);
    expect(checked).toEqual(input);
    expect(checked.manual).not.toBe(manual);
    expect(checked.capabilities).not.toBe(capabilities);
  });

  it.each([
    { extra: true },
    { capabilities: null },
    { capabilities: { contextWindow: 2_000_001 } },
    { capabilities: { maxOutputTokens: 0 } },
    { capabilities: { supportsImages: 'yes' } },
    { capabilities: { contextWindow: 10, maxOutputTokens: 11 } },
    { capabilities: { unknown: true } },
    { manual: { ...manual, apiKey: 'private-key' } },
    { manual: { ...manual, activeProviderId: 'unknown' } },
  ])('rejects malformed or unknown fields %#', (fields) => {
    expect(() => validateModelConnectionDescription({ ...fixture, ...fields })).toThrow(
      'errors.invalid-input',
    );
  });

  it('keeps the standard Responses model bound', () => {
    expect(() =>
      parseResponsesConnectionSettings({
        baseUrl: 'https://example.test/v1',
        model: 'x'.repeat(129),
        authMode: 'gateway-key',
      }),
    ).toThrow('errors.invalid-input');
  });
});
