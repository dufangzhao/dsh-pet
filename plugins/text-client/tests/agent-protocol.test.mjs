import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  answerAgentPrompt,
  decideAgentApproval,
  fetchManualModels,
  getAgentApprovals,
  getAgentAudit,
  getAgentPolicy,
  getImageCatalog,
  getSkills,
  parseEvent,
  parseSnapshot,
  rescanSkills,
  streamEvents,
  toggleSkill,
  updateAgentPolicy,
  uploadMaterial,
} from '../src/protocol.ts';

const policy = {
  workspaceRoot: null,
  scope: 'workspace-write',
  approval: 'ask',
  networkPolicy: 'deny',
  preset: 'workspace-ask',
  policyEpoch: 1,
  revision: 1,
};
const digest = 'a'.repeat(64);
const pendingApproval = {
  approvalId: 'approval-1',
  taskId: 'input-1',
  inputId: 'input-1',
  toolName: 'fs_write',
  riskTier: 'write-workspace',
  summary: 'Write a file',
  target: 'draft.txt',
  detail: '',
  actionDigest: digest,
  policyEpoch: 1,
  createdAt: 1,
  expiresAt: 2,
};
const pendingPrompt = {
  promptId: 'prompt:1',
  taskId: 'input-1',
  inputId: 'input-1',
  kind: 'ask-user',
  question: 'Continue?',
  options: ['yes'],
  allowFreeText: false,
  createdAt: 1,
  expiresAt: 2,
};
const tool = {
  callId: 'call-1',
  taskId: 'input-1',
  toolName: 'fs_write',
  label: 'Write a file',
  status: 'waiting-approval',
  startedAt: 1,
  updatedAt: 2,
};
const skill = {
  name: 'drafting',
  description: 'Create a draft.',
  sourceTier: 'builtin',
  enabled: true,
  valid: true,
};
const imageCatalog = {
  status: 'ready',
  connectorId: 'pet.model-connection-magpie/magpie',
  models: [{ id: 'art', label: 'Art' }],
  defaultModelId: 'art',
};
const credential = {
  required: true,
  available: false,
  source: 'none',
  version: 'v2',
  writable: true,
};
const capabilities = { contextWindow: 6000, maxOutputTokens: 1000, supportsImages: false };
const manual = {
  providers: [
    {
      id: 'saved',
      label: 'Saved',
      baseUrl: 'https://gateway.example/v1',
      authMode: 'api-key',
      models: [{ id: 'chat', label: 'Chat', ...capabilities }],
    },
  ],
  activeProviderId: 'saved',
  activeModelId: 'chat',
};
const connector = {
  id: 'pet.model-connection-manual/manual',
  label: 'Manual',
  configRevision: 1,
  synthetic: false,
  settings: null,
  model: 'chat',
  credential,
};
const modelView = (entry) => ({
  profileRevision: 1,
  desired: { mode: 'model', connectorId: entry.id },
  applied: null,
  enabled: false,
  connectors: [entry],
  check: {
    state: 'configured',
    commandId: null,
    binding: null,
    startedAt: null,
    checkedAt: null,
    elapsedMs: null,
    evidence: null,
    error: null,
  },
  error: null,
});
const legacy = {
  protocolVersion: 1,
  epoch: 'epoch-1',
  now: 1,
  cursor: 0,
  agent: {
    id: 'companion',
    name: 'Companion',
    profileRevision: 1,
    harness: 'cortico',
    mode: 'model',
    status: 'ready',
    error: null,
  },
  messages: [],
  tasks: [],
  facts: [],
  plugins: [],
  model: modelView(connector),
};

test('projects old and new snapshots and rejects malformed present Agent fields', () => {
  assert.deepEqual(parseSnapshot(legacy), { ok: true, value: legacy });
  const snapshot = {
    ...legacy,
    agentPolicy: { ...policy, privateDetail: 'discard' },
    pendingApprovals: [pendingApproval],
    pendingPrompts: [pendingPrompt],
    toolActivity: [tool],
    skills: [skill, { ...skill, sourceTier: 'workspace' }],
    imageModels: imageCatalog,
    model: modelView({
      ...connector,
      manual,
      capabilities,
      providerCredentials: { saved: { ...credential, apiKey: 'discard' } },
    }),
  };
  const parsed = parseSnapshot(snapshot);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.value.agentPolicy, policy);
  assert.deepEqual(parsed.value.model.connectors[0].manual, manual);
  assert.deepEqual(parsed.value.model.connectors[0].capabilities, capabilities);
  assert.deepEqual(parsed.value.model.connectors[0].providerCredentials, { saved: credential });
  assert.deepEqual(parsed.value.pendingApprovals, [pendingApproval]);
  assert.deepEqual(parsed.value.pendingPrompts, [pendingPrompt]);
  assert.deepEqual(parsed.value.toolActivity, [tool]);
  assert.deepEqual(parsed.value.skills, [skill, { ...skill, sourceTier: 'workspace' }]);
  assert.deepEqual(parsed.value.imageModels, imageCatalog);

  for (const corrupted of [
    { agentPolicy: { ...policy, preset: 'full-access' } },
    { pendingApprovals: [{ ...pendingApproval, actionDigest: 'bogus' }] },
    { pendingPrompts: [{ ...pendingPrompt, options: ['yes', 'yes'] }] },
    { toolActivity: [{ ...tool, updatedAt: -1 }] },
    { skills: [{ ...skill, sourceTier: 'other' }] },
    { skills: [skill, skill] },
    { imageModels: { ...imageCatalog, defaultModelId: 'unknown' } },
    { model: modelView({ ...connector, capabilities: { supportsImages: 'true' } }) },
    { model: modelView({ ...connector, manual: { ...manual, activeModelId: 'unknown' } }) },
    {
      model: modelView({
        ...connector,
        providerCredentials: { saved: { ...credential, writable: 'yes' } },
      }),
    },
  ]) {
    assert.equal(parseSnapshot({ ...snapshot, ...corrupted }).ok, false);
  }
});

test('Agent changes are transient refresh hints and empty persistent events are refused', async (t) => {
  const changes = ['approval', 'prompt', 'tool', 'policy', 'skill'];
  const forged = changes.map((kind, index) => ({
    id: 'event-' + index,
    epoch: 'epoch',
    sequence: 1 + index,
    time: 1,
    kind,
    data: {},
  }));
  for (const event of forged) assert.equal(parseEvent(event), null);
  const frames = [
    ...forged.map(
      (event) => `id: ${event.sequence}\nevent: companion\ndata: ${JSON.stringify(event)}\n\n`,
    ),
    `event: refresh\ndata: ${JSON.stringify({ changes })}\n\n`,
  ].join('');
  t.mock.method(globalThis, 'fetch', async () => new Response(frames));
  const received = [];
  let invalid = 0;
  const result = await streamEvents(
    { baseUrl: 'http://127.0.0.1:2000', token: 'example-token' },
    {
      after: 0,
      epoch: 'epoch',
      signal: new AbortController().signal,
      onInvalidEvent: () => invalid++,
    },
    (event) => received.push(event),
  );
  assert.deepEqual(result, { kind: 'ended' });
  assert.equal(invalid, forged.length);
  assert.deepEqual(received, [{ kind: 'refresh', changes }]);
});

test('sends each new Agent request with bounded authenticated transport and checks response identity', async (t) => {
  const transport = { baseUrl: 'http://127.0.0.1:2000', token: 'example-token' };
  let response;
  const sent = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, value: response }),
  );
  const approval = {
    approvalId: 'approval:1',
    approved: false,
    reason: 'No changes',
    actionDigest: digest,
    policyEpoch: 1,
  };
  const answer = { promptId: 'prompt:1', selectedOption: 'yes' };
  const update = {
    workspaceRoot: '/workspace',
    expectedRevision: 1,
    scope: policy.scope,
    approval: policy.approval,
    networkPolicy: policy.networkPolicy,
    completePromptId: 'prompt:1',
  };
  const directory = { skills: [skill], revision: 2 };
  const fetched = { providerId: 'saved', models: [{ id: 'chat', label: 'Chat', capabilities }] };
  const fetchCommand = {
    providerId: 'saved',
    expectedConfigRevision: 1,
    expectedCredentialVersion: 'v2',
  };
  const cases = [
    [() => getAgentPolicy(transport), '/api/agent-policy', policy],
    [() => updateAgentPolicy(transport, update), '/api/agent-policy', policy, update],
    [
      () => getAgentApprovals(transport),
      '/api/approvals',
      { pendingApprovals: [pendingApproval], pendingPrompts: [pendingPrompt] },
    ],
    [
      () => decideAgentApproval(transport, approval),
      '/api/approvals/approval%3A1/decision',
      null,
      approval,
    ],
    [() => answerAgentPrompt(transport, answer), '/api/prompts/prompt%3A1/answer', null, answer],
    [
      () => getAgentAudit(transport, { cursor: 'next-1', limit: 3 }),
      '/api/audit?cursor=next-1&limit=3',
      { entries: [], next: null },
    ],
    [() => getSkills(transport), '/api/skills', directory],
    [
      () => toggleSkill(transport, { name: 'drafting', enabled: true, expectedRevision: 1 }),
      '/api/skills/drafting/toggle',
      directory,
      { enabled: true, expectedRevision: 1 },
    ],
    [() => rescanSkills(transport), '/api/skills/rescan', directory, {}],
    [
      () => fetchManualModels(transport, fetchCommand),
      '/api/model/fetch-models',
      fetched,
      fetchCommand,
    ],
    [() => getImageCatalog(transport), '/api/model/image-catalog', imageCatalog],
  ];
  for (const [call, route, value, payload] of cases) {
    response = value;
    assert.deepEqual(await call(), { ok: true, value });
    const [url, init] = sent.mock.calls.at(-1).arguments;
    assert.equal(url, transport.baseUrl + route);
    assert.equal(init.headers.Authorization, 'Bearer ' + transport.token);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(init.method, payload === undefined ? 'GET' : 'POST');
    if (payload !== undefined) assert.deepEqual(JSON.parse(init.body), payload);
  }
  const bytes = new Uint8Array([1, 2, 3]);
  response = {
    id: 'upload-1',
    kind: 'file',
    name: '参考.zip',
    mediaType: 'application/octet-stream',
    sizeBytes: bytes.length,
    sha256: digest,
    durationMs: null,
    audience: { kind: 'owner-private' },
    originInputIds: [],
  };
  const upload = { kind: 'file', name: response.name, mediaType: 'application/zip', bytes };
  assert.deepEqual(await uploadMaterial(transport, upload), { ok: true, value: response });
  const [url, request] = sent.mock.calls.at(-1).arguments;
  assert.equal(url, transport.baseUrl + '/api/materials');
  assert.equal(request.headers['X-Pet-Material-Name'], encodeURIComponent(upload.name));
  assert.equal(request.headers['X-Pet-Material-Kind'], 'file');
  assert.deepEqual(request.body, bytes);
  response = { ...response, originInputIds: ['other'] };
  assert.equal((await uploadMaterial(transport, upload)).ok, false);
  response = { ...fetched, providerId: 'other' };
  assert.equal((await fetchManualModels(transport, fetchCommand)).ok, false);
});
