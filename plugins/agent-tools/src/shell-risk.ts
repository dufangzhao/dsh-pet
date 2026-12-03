import path from 'node:path';
import type { AgentToolAssessment, AgentToolExecutionContext } from '@pet/companion-runtime';
import { KernelFault } from '@pet/host-kernel';
import { inspectPath } from './workspace-path.js';

const windows = process.platform === 'win32';
const shellOperators = /^[;&|<>(){}\r\n]+$/u;
const destructiveVerbs = new Set([
  'rm',
  'rmdir',
  'rd',
  'ri',
  'del',
  'erase',
  'unlink',
  'shred',
  'truncate',
  'remove-item',
  'clear-content',
  'format',
  'format-volume',
  'clear-disk',
  'diskpart',
  'sudo',
  'doas',
  'runas',
  'kill',
  'pkill',
  'killall',
  'stop-process',
  'taskkill',
  'shutdown',
  'restart-computer',
]);
const writeVerbs =
  /^(?:cp|copy|cpi|copy-item|mv|move|mi|move-item|install|touch|mkdir|md|new-item|tee|tee-object|set-content|sc|add-content|ac|out-file|set-item|set-itemproperty|new-itemproperty|chmod|chown)$/iu;
const systemPath =
  /^(?:(?:[a-z]:)?[\\/](?:windows|program files(?: \(x86\))?|programdata|users[\\/]public)|[\\/](?:bin|boot|dev|etc|lib(?:64)?|proc|sbin|sys|usr|var))(?=$|[\\/])/iu;
const systemVariable =
  /^(?:\$(?:\{)?env:(?:systemroot|windir|programfiles|programdata)|%(?:systemroot|windir|programfiles|programdata)%)/iu;
const outsideVariable =
  /^(?:~(?:$|[^/\\]*[/\\])|\$(?:\{)?(?:home|env:(?:home|userprofile|localappdata|appdata))\b|%(?:home|userprofile|localappdata|appdata)%|(?:hklm|hkcu|registry|env):)/iu;

function commandSegments(command: string): string[][] {
  const segments: string[][] = [[]];
  const words = command.matchAll(
    /"(?:\\.|[^"])*"|'(?:''|[^'])*'|[;&|<>(){}\r\n]+|[^\s"';&|<>(){}]+/gu,
  );
  for (const [word] of words) {
    if (/^[;&|(){}\r\n]+$/u.test(word)) segments.push([]);
    else {
      const quoted = word.startsWith('"') || word.startsWith("'");
      segments.at(-1)?.push(quoted ? word.slice(1, -1) : word);
    }
  }
  return segments;
}

function verb(word: string): string {
  return path.win32
    .basename(word)
    .replace(/\.(exe|cmd|bat)$/iu, '')
    .toLowerCase();
}

function changesSystem(words: readonly string[]): boolean {
  const first = words.findIndex(
    (word) => !/^[\w_]+=/u.test(word) && !['env', 'command', 'builtin'].includes(verb(word)),
  );
  const command = verb(words[first] ?? '');
  if (destructiveVerbs.has(command)) return true;
  const switches = words.slice(first + 1);
  // Nested command strings hide their effects from literal path inspection.
  if (command === 'cmd' && switches.some((arg) => /^\/[ck]$/iu.test(arg))) return true;
  if (['bash', 'sh', 'zsh'].includes(command) && switches.some((arg) => /^-[a-z]*c$/iu.test(arg)))
    return true;
  if (
    ['powershell', 'pwsh'].includes(command) &&
    switches.some((arg) => /^-(?:c|command|enc|encodedcommand)$/iu.test(arg))
  )
    return true;
  if (command === 'git') {
    if (switches.includes('reset') && switches.includes('--hard')) return true;
    if (
      switches.includes('push') &&
      switches.some((arg) => /^(-f|--force(?:-with-lease|-if-includes)?(?:=.*)?|\+)/u.test(arg))
    )
      return true;
    if (switches.includes('clean') && switches.some((arg) => /^(-[a-z]*f|--force)/u.test(arg)))
      return true;
  }
  if (command === 'start-process' && switches.some((arg) => /^(?:-verb:)?runas$/iu.test(arg)))
    return true;
  return switches.some((word, index) => {
    const target = unflag(word);
    const redirection = switches[index - 1]?.includes('>') === true;
    return (
      (writeVerbs.test(command) || redirection) &&
      (systemPath.test(target) ||
        systemVariable.test(target) ||
        /^(?:hklm|registry):/iu.test(target))
    );
  });
}

function unflag(value: string): string {
  return value.replace(/^(?:--?[\w-]+|\/[\w-]+)[=:]/u, '');
}

function potentialPath(word: string): boolean {
  if (!word || word.startsWith('-') || word.startsWith('$') || shellOperators.test(word))
    return false;
  if (windows && /^\/(?:[a-z]|recurse|force)$/iu.test(word)) return false;
  return !/^[a-z][a-z0-9+.-]*:\/\//iu.test(word);
}

export function assessSandboxShell(command: string): AgentToolAssessment {
  if (!command.trim() || command.includes('\0')) throw new KernelFault('invalid-input');
  return {
    riskTier: 'exec-workspace',
    target: command,
    summary: 'Run shell command in the execution container',
    detail: 'Isolated container working directory: /work',
    destructive: commandSegments(command).some(changesSystem),
    processIsolated: true,
  };
}

export async function assessShell(
  command: string,
  requested: string,
  context: AgentToolExecutionContext,
) {
  if (!command.trim() || command.includes('\0')) throw new KernelFault('invalid-input');
  context.signal.throwIfAborted();
  const cwd = await inspectPath(context.policy, requested);
  let outside = cwd.scope === 'outside';
  let destructive = false;
  for (const segment of commandSegments(command)) {
    context.signal.throwIfAborted();
    destructive ||= changesSystem(segment);
    if (outside) continue;
    for (const token of segment) {
      const word = unflag(token);
      if (
        outsideVariable.test(word) ||
        systemVariable.test(word) ||
        word.split(windows ? /[\\/]/u : '/').includes('..') ||
        (windows && (/^[a-z]:(?![/\\])/iu.test(word) || /^[\\/]{2}[?.][\\/]/u.test(word)))
      ) {
        outside = true;
        break;
      }
      if (!potentialPath(word)) continue;
      const prefix = word.split(/[?*]/u, 1)[0];
      if (!prefix) continue;
      const candidate = path.isAbsolute(prefix) ? prefix : path.join(cwd.target, prefix);
      try {
        const target = await inspectPath(context.policy, candidate, true);
        if (target.scope === 'outside') {
          outside = true;
          break;
        }
      } catch (error) {
        // A shell argument may be an expression or a literal that cannot be a filesystem path.
        if (!(error instanceof KernelFault) || error.error.code !== 'invalid-input') throw error;
      }
    }
  }
  const assessment: AgentToolAssessment = {
    riskTier: outside ? 'exec-outside' : 'exec-workspace',
    target: command,
    summary: 'Run shell command',
    detail: 'Working directory: ' + cwd.target,
    destructive,
    // The working directory and process cleanup leave the shell's filesystem access unrestricted.
    processIsolated: false,
  };
  return { assessment, cwd };
}
