import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import type { Result } from '@pet/contracts';
import type {
  AgentInteractiveRequest,
  AgentPromptResponse,
  AgentToolDefinition,
  AgentToolExecutionContext,
} from '@pet/companion-runtime';
import { KernelFault } from '@pet/host-kernel';
import { failed, fitText, objectInput, tool, withTruncation } from './tool-helpers.js';

export interface AgentInteractivePromptPort {
  requestInteractivePrompt(
    request: AgentInteractiveRequest,
    signal: AbortSignal,
  ): Promise<Result<AgentPromptResponse>>;
}

export interface AgentWebFetchOptions {
  /** Explicit test seam. Production uses a direct socket pinned to a checked DNS answer. */
  readonly fetchImpl?: typeof fetch;
  readonly allowPrivateTestTargets?: boolean;
}

export function promptContext(context: AgentToolExecutionContext) {
  return {
    callId: context.callId,
    taskId: context.taskId,
    inputId: context.inputId,
    policyEpoch: context.policy.policyEpoch,
  };
}

function createAskTool(prompts: AgentInteractivePromptPort): AgentToolDefinition {
  return tool<{ question: string; options?: string[]; allowFreeText?: boolean }>({
    name: 'ask_user',
    description: 'Pause the turn for one question and return the owner’s answer or cancellation.',
    inputSchema: objectInput(
      {
        question: { type: 'string', minLength: 1, maxLength: 2048 },
        options: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          uniqueItems: true,
          items: { type: 'string', minLength: 1, maxLength: 256 },
        },
        allowFreeText: { type: 'boolean' },
      },
      ['question'],
    ),
    interruptible: true,
    classify: ({ question }) => ({
      riskTier: 'read-workspace',
      target: question,
      summary: 'Ask the user a question',
      detail: question,
    }),
    async execute(args, context) {
      if (!args.question.trim() || (args.allowFreeText === false && !args.options?.length))
        return failed('invalid-input');
      if (context.signal.aborted) return failed('cancelled');
      const result = await prompts.requestInteractivePrompt(
        {
          ...promptContext(context),
          ...args,
          kind: 'ask-user',
        },
        context.signal,
      );
      if (!result.ok) return result;
      if ('workspacePath' in result.value) return failed('unavailable');
      return { ok: true, value: { status: 'answered', ...result.value } };
    },
  });
}

const maxResponseBytes = 256 * 1024;
const webTimeoutMs = 15_000;
const disallowed = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  disallowed.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const)
  disallowed.addSubnet(address, prefix, 'ipv6');
const ipv6Global = new BlockList();
ipv6Global.addSubnet('2000::', 3, 'ipv6');

function isPublicAddress(address: string, family: number): boolean {
  if (family === 4) return !disallowed.check(address, 'ipv4');
  return family === 6 && ipv6Global.check(address, 'ipv6') && !disallowed.check(address, 'ipv6');
}

function webUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new KernelFault('invalid-input');
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password)
    throw new KernelFault('invalid-input');
  url.hash = '';
  return url;
}

function hostName(url: URL): string {
  return url.hostname
    .replace(/^\[|\]$/gu, '')
    .replace(/\.$/u, '')
    .toLowerCase();
}

function checkHost(host: string): void {
  const family = isIP(host);
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    (family !== 0 && !isPublicAddress(host, family))
  )
    throw new KernelFault('permission-denied');
}

async function resolvePublicHost(host: string) {
  const answers = await lookup(host, { all: true });
  const first = answers[0];
  if (!first) throw new KernelFault('network');
  if (answers.some(({ address, family }) => !isPublicAddress(address, family)))
    throw new KernelFault('permission-denied');
  return first;
}

const publicLookup: LookupFunction = (hostname, options, done) => {
  void resolvePublicHost(hostname).then(
    (answer) => {
      if (options.all) done(null, [answer]);
      else done(null, answer.address, answer.family);
    },
    (error: unknown) => done(error instanceof Error ? error : new KernelFault('network'), '', 0),
  );
};

interface WebResponse {
  readonly status: number;
  readonly body: Readable;
  header(name: string): string | undefined;
}

function requestNetwork(url: URL, signal: AbortSignal): Promise<WebResponse> {
  return new Promise((resolve, reject) => {
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    // Let the socket consume the validated DNS answer directly. The URL still owns Host and SNI.
    const pending = request(
      url,
      {
        agent: false,
        lookup: publicLookup,
        signal,
        headers: {
          Accept: 'text/*, application/json, application/xml',
          'Accept-Encoding': 'identity',
        },
      },
      (response) => {
        resolve({
          status: response.statusCode ?? 0,
          body: response,
          header(name) {
            const value = response.headers[name];
            return Array.isArray(value) ? value.join(', ') : value;
          },
        });
      },
    );
    pending.once('error', reject);
    pending.end();
  });
}

async function requestTest(
  url: URL,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
  allowPrivate: boolean,
): Promise<WebResponse> {
  const host = hostName(url);
  if (!allowPrivate && !isIP(host)) await resolvePublicHost(host);
  const response = await fetchImpl(url, { redirect: 'manual', signal });
  return {
    status: response.status,
    body: response.body ? Readable.fromWeb(response.body, { signal }) : Readable.from([]),
    header: (name) => response.headers.get(name) ?? undefined,
  };
}

function createWebTool(options: AgentWebFetchOptions): AgentToolDefinition {
  const { fetchImpl, allowPrivateTestTargets = false } = options;
  if (allowPrivateTestTargets && !fetchImpl) throw new KernelFault('invalid-input');
  return tool<{ url: string; maxBytes?: number }>({
    name: 'web_fetch',
    description: 'Fetch UTF-8 text from a public HTTP(S) URL without following redirects.',
    inputSchema: objectInput(
      {
        url: { type: 'string', minLength: 1, maxLength: 2048 },
        maxBytes: { type: 'integer', minimum: 1, maximum: maxResponseBytes },
      },
      ['url'],
    ),
    interruptible: true,
    classify(args) {
      const target = webUrl(args.url).href;
      return { riskTier: 'network', target, summary: 'Fetch a web page', detail: target };
    },
    async execute(args, context, assessment) {
      const timeout = AbortSignal.timeout(webTimeoutMs);
      const signal = AbortSignal.any([context.signal, timeout]);
      let response: WebResponse | undefined;
      try {
        signal.throwIfAborted();
        const url = webUrl(args.url);
        if (url.href !== assessment.target) return failed('conflict');
        if (!allowPrivateTestTargets) checkHost(hostName(url));
        response = fetchImpl
          ? await requestTest(url, signal, fetchImpl, allowPrivateTestTargets)
          : await requestNetwork(url, signal);
        const { status } = response;
        if (status >= 300 && status < 400)
          return failed('network', 'The server redirected the request.');
        if (status < 200 || status >= 300) return failed('network', 'HTTP status ' + status + '.');
        if (Number(response.header('content-length')) > maxResponseBytes)
          return failed('quota-exceeded', 'The response exceeds 256 KiB.');
        const encoding = response.header('content-encoding');
        if (!fetchImpl && encoding !== undefined && encoding.toLowerCase() !== 'identity')
          return failed('invalid-input', 'The server returned an unsupported content encoding.');

        const previewLimit = args.maxBytes ?? maxResponseBytes;
        const preview: Buffer[] = [];
        let count = 0;
        for await (const block of response.body as AsyncIterable<Uint8Array>) {
          signal.throwIfAborted();
          const remaining = previewLimit - count;
          count += block.byteLength;
          if (count > maxResponseBytes)
            return failed('quota-exceeded', 'The response exceeds 256 KiB.');
          if (remaining > 0) preview.push(Buffer.from(block.subarray(0, remaining)));
        }
        signal.throwIfAborted();
        const bytes = Buffer.concat(preview);
        const truncated = count > previewLimit;
        if (bytes.includes(0)) return failed('invalid-input', 'The response is not UTF-8 text.');
        let text: string;
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated });
        } catch {
          return failed('invalid-input', 'The response is not UTF-8 text.');
        }
        return {
          ok: true,
          value: fitText(text, truncated, (prefix, clipped) => ({
            url: url.href,
            status,
            text: withTruncation(prefix, clipped),
            truncated: clipped,
          })),
        };
      } catch (error) {
        if (context.signal.aborted) return failed('cancelled');
        if (timeout.aborted) return failed('timeout');
        if (error instanceof KernelFault) return { ok: false, error: error.error };
        return failed('network');
      } finally {
        response?.body.destroy();
      }
    },
  });
}

export function createInteractiveTools(
  prompts: AgentInteractivePromptPort,
  web: AgentWebFetchOptions = {},
): readonly AgentToolDefinition[] {
  return [createAskTool(prompts), createWebTool(web)];
}
