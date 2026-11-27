// Controlled OpenAI-compatible upstream used by the Windows Magpie acceptance fixture.
// Snapshot of QA's mock-upstream.mjs. Only route and request metadata go into the counter log.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.MOCK_PORT || 4199);
const logFile = process.env.MOCK_LOG || path.join(here, 'mock-requests.jsonl');
const stateFile = process.env.MOCK_STATE || path.join(here, 'mock-state.json');

const defaultState = {
  models: [
    { id: 'mock-alpha', name: 'Mock Alpha', context: 32768, output: 4096 },
    { id: 'mock-beta', name: 'Mock Beta', context: 65536, output: 8192 },
  ],
  fail: false,
  failStatus: 500,
  delayMs: 0,
  reply: 'magpie-pet-upstream-ok',
};
let state = { ...defaultState };
try { state = { ...defaultState, ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) }; } catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
let seq = 0;
const counts = new Map();

function saveState() {
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
}
function log(rec) {
  fs.appendFileSync(logFile, JSON.stringify(rec) + '\n');
}
function countKey(m) { return m || '(none)'; }

function json(res, code, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), ...headers });
  res.end(data);
}

function sseChunk(res, obj) {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      // Leave malformed fixture requests visible in the request log without parsed fields.
    }
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const id = ++seq;
    const rec = {
      seq: id,
      ts: new Date().toISOString(),
      method: req.method,
      path: url.pathname,
      model: body?.model || null,
      stream: body?.stream ?? null,
      auth: req.headers['authorization'] ? 'present' : 'absent',
      userAgent: req.headers['user-agent'] || '',
      bodyBytes: Buffer.byteLength(raw),
    };

    if (url.pathname === '/control' && req.method === 'POST') {
      if (body && typeof body === 'object') {
        state = { ...state, ...body };
        if (!Array.isArray(state.models)) state.models = defaultState.models;
        saveState();
      }
      return json(res, 200, { ok: true, state });
    }
    if (url.pathname === '/stats') {
      return json(res, 200, { seq, counts: Object.fromEntries(counts), state });
    }
    if (url.pathname === '/reset') {
      seq = 0;
      counts.clear();
      fs.writeFileSync(logFile, '');
      return json(res, 200, { ok: true });
    }

    log(rec);
    const modelKey = countKey(rec.model);
    counts.set(modelKey, (counts.get(modelKey) || 0) + 1);

    if (url.pathname === '/v1/models' || url.pathname === '/models') {
      return json(res, 200, {
        object: 'list',
        data: state.models.map((m) => ({
          id: m.id, object: 'model', created: 0, owned_by: 'mock',
          name: m.name, context_window: m.context ?? 32768,
        })),
      });
    }

    if (url.pathname === '/v1/chat/completions' || url.pathname === '/chat/completions') {
      const finish = () => {
        if (state.fail) return json(res, state.failStatus || 500, { error: { message: 'mock upstream failure', type: 'mock_error' } });
        const model = body?.model || 'mock-alpha';
        if (body?.stream) {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
          const base = { id: `chatcmpl-mock-${id}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model };
          sseChunk(res, { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
          sseChunk(res, { ...base, choices: [{ index: 0, delta: { content: state.reply }, finish_reason: null }] });
          sseChunk(res, { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 } });
          res.write('data: [DONE]\n\n');
          return res.end();
        }
        return json(res, 200, {
          id: `chatcmpl-mock-${id}`, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model,
          choices: [{ index: 0, message: { role: 'assistant', content: state.reply }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
        });
      };
      if (state.delayMs > 0) return setTimeout(finish, state.delayMs);
      return finish();
    }

    return json(res, 404, { error: { message: `mock: no route ${url.pathname}` } });
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`mock-upstream listening on http://127.0.0.1:${port}`);
  console.log(`log: ${logFile}`);
});
