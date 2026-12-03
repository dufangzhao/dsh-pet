import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { KernelFault } from '@pet/host-kernel';

interface SearchMatcher {
  find(lines: string[], limit: number, signal: AbortSignal): Promise<number[]>;
  close(): Promise<void>;
}

const regexWorker = [
  "const { parentPort, workerData } = require('node:worker_threads');",
  'const pattern = new RegExp(workerData.query, workerData.flags);',
  "parentPort.on('message', ({ lines, limit }) => {",
  '  const found = [];',
  '  for (let index = 0; index < lines.length && found.length < limit; index++) {',
  '    if (pattern.test(lines[index])) found.push(index);',
  '  }',
  '  parentPort.postMessage(found);',
  '});',
].join('\n');

export function createSearchMatcher(
  query: string,
  regex: boolean,
  caseSensitive: boolean,
): SearchMatcher {
  if (!regex) {
    const needle = caseSensitive ? query : query.toLowerCase();
    return {
      async find(lines, limit, signal) {
        signal.throwIfAborted();
        const found: number[] = [];
        for (const [index, line] of lines.entries()) {
          if ((caseSensitive ? line : line.toLowerCase()).includes(needle)) found.push(index);
          if (found.length === limit) break;
        }
        return found;
      },
      async close() {},
    };
  }

  const flags = caseSensitive ? 'u' : 'iu';
  try {
    new RegExp(query, flags);
  } catch {
    throw new KernelFault('invalid-input');
  }
  // Model-supplied patterns can backtrack indefinitely. Cancellation must stay off that thread.
  const worker = new Worker(regexWorker, {
    eval: true,
    workerData: { query, flags },
    execArgv: [],
  });
  let exited = false;
  worker.once('exit', () => {
    exited = true;
  });
  worker.on('error', () => {
    exited = true;
  });
  return {
    async find(lines, limit, signal) {
      signal.throwIfAborted();
      if (exited) throw new KernelFault('unavailable');
      const reply = once(worker, 'message', { signal });
      worker.postMessage({ lines, limit });
      const [matches] = await reply;
      return matches as number[];
    },
    async close() {
      await worker.terminate();
    },
  };
}
