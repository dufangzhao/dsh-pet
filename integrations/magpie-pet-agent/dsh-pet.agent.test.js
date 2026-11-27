import assert from 'node:assert/strict';
import test from 'node:test';
import { agent, connect } from './dsh-pet.agent.js';

const gateway = { key: 'magpie-dsh-pet', v1: 'http://127.0.0.1:3425/v1' };

test('exports the offered text models and full route IDs to its connect-only handoff', () => {
  assert.equal(agent.config, '~/.config/dsh-pet/magpie-agent.json');
  assert.equal('model' in agent, false);
  assert.equal('startup' in agent, false);

  assert.deepEqual(
    connect({
      gateway,
      models: [
        { id: 'fixture/nested/model-a', name: 'Fixture Alpha', context: 64000 },
        { id: 'group/pet-qa', name: 'Pet QA' },
      ],
      decisionModels: [{ id: 'group/decision-only', name: 'Decision QA' }],
    }),
    {
      version: 1,
      baseUrl: 'http://127.0.0.1:3425/v1',
      clientId: 'magpie-dsh-pet',
      models: [
        { id: 'fixture/nested/model-a', label: 'Fixture Alpha' },
        { id: 'group/pet-qa', label: 'Pet QA' },
      ],
    },
  );
});

test('allows an empty catalog and normalizes a loopback IPv6 base URL', () => {
  assert.deepEqual(connect({ gateway: { ...gateway, v1: 'http://[::1]:3425/v1/' }, models: [] }), {
    version: 1,
    baseUrl: 'http://[::1]:3425/v1',
    clientId: 'magpie-dsh-pet',
    models: [],
  });
});

test('rejects unsupported gateways and keys without exposing key material', () => {
  for (const v1 of [
    'http://example.test/v1',
    'http://127.0.0.1:65536/v1',
    'http://localhost@other.test/v1',
    'http://127.0.0.1/v1?redirect=1',
  ]) {
    assert.throws(() => connect({ gateway: { ...gateway, v1 }, models: [] }), /local HTTP/);
  }

  assert.throws(
    () => connect({ gateway: { ...gateway, key: 'unrecognized-fixture-key' }, models: [] }),
    { message: "Pet Agent requires Magpie's public loopback client ID." },
  );
  assert.throws(() => connect({ gateway }), /did not provide the Pet Agent model catalog/);
});
