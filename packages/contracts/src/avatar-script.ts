import {
  AVATAR_EXPRESSION_KEYS,
  AVATAR_STANDARD_VOCAB,
  AVATAR_TAG_MAX_LENGTH,
  isAvatarLabel,
  type AvatarExpressionKey,
  type AvatarVocab,
} from './avatar-pack.js';

export type AvatarScriptBeat =
  | { kind: 'text'; text: string }
  | { kind: 'action'; actions: readonly string[] }
  | { kind: 'expression'; expression: AvatarExpressionKey; offset: number };

export interface ParsedAvatarScript {
  beats: readonly AvatarScriptBeat[];
  plainText: string;
  /** Unrecognized labels omitted from beats. Their source text stays in plainText. */
  dropped: readonly string[];
}

function labels<Key extends string>(
  vocab: Readonly<Record<string, readonly string[]>>,
  isKey: (key: string) => key is Key,
): ReadonlyMap<string, Key> {
  const map = new Map<string, Key>();
  for (const [key, aliases] of Object.entries(vocab)) {
    if (!isKey(key)) continue;
    for (const term of [key, ...aliases]) map.set(term.toLowerCase(), key);
  }
  return map;
}

const isAction = (key: string): key is string => isAvatarLabel(key);
const isExpression = (key: string): key is AvatarExpressionKey =>
  AVATAR_EXPRESSION_KEYS.some((expression) => expression === key);

const CONTAINER_PREFIX = /^ {0,3}(?:(>[ \t]?)|(?:[-*+]|\d{1,9}[.)])[ \t]+)/u;
const QUOTE_PREFIX = /^ {0,3}>[ \t]?/u;
const FENCE = /^ {0,3}(\x60{3,}|~{3,})(.*)$/su;

function* fencedBlocks(text: string): Generator<{ start: number; end: number }> {
  let open:
    { start: number; containers: readonly ('quote' | number)[]; markers: string } | undefined;
  for (const line of text.matchAll(/[^\r\n]*(?:\r\n|[\r\n]|$)/gu)) {
    const start = line.index;
    const body = line[0].replace(/[\r\n]+$/u, '');
    let content = body;
    if (open) {
      // Consume only the opening containers. Extra markers are literal code.
      for (const [index, container] of open.containers.entries()) {
        if (container === 'quote') {
          const prefix = QUOTE_PREFIX.exec(content);
          if (prefix) {
            content = content.slice(prefix[0].length);
            continue;
          }
        } else {
          const indent = /^[ \t]*/u.exec(content)?.[0].length ?? 0;
          if (indent >= container) {
            content = content.slice(container);
            continue;
          }
          if (!content.trim() && !open.containers.slice(index).includes('quote')) break;
        }
        yield { start: open.start, end: start };
        open = undefined;
        content = body;
        break;
      }
      if (open) {
        const close = FENCE.exec(content);
        if (close?.[1]?.startsWith(open.markers) && /^[ \t]*$/u.test(close[2] ?? '')) {
          yield { start: open.start, end: start + line[0].length };
          open = undefined;
        }
        continue;
      }
    }

    const containers: ('quote' | number)[] = [];
    for (
      let prefix = CONTAINER_PREFIX.exec(content);
      prefix;
      prefix = CONTAINER_PREFIX.exec(content)
    ) {
      containers.push(prefix[1] ? 'quote' : prefix[0].length);
      content = content.slice(prefix[0].length);
    }
    const fence = FENCE.exec(content);
    const markers = fence?.[1];
    const tail = fence?.[2] ?? '';
    if (!markers) continue;
    if (markers[0] !== '`' || !tail.includes('`')) {
      open = { start, containers, markers };
    }
  }
  if (open) yield { start: open.start, end: text.length };
}

const TAGS =
  /(?<!\x60)(?<code>\x60+)(?!\x60)[\s\S]*?(?<!\x60)\k<code>(?!\x60)|【(?<action>[^【】\x60\r\n\u2028\u2029]*)】|<(?<expression>[^<>\x60\r\n\u2028\u2029]*)>|＜(?<wide>[^＜＞\x60\r\n\u2028\u2029]*)＞/gu;

export function parseAvatarScript(
  text: string,
  vocab: AvatarVocab = AVATAR_STANDARD_VOCAB,
): ParsedAvatarScript {
  const actions = labels(vocab.actions, isAction);
  const expressions = labels(vocab.expressions, isExpression);
  const beats: AvatarScriptBeat[] = [];
  const dropped: string[] = [];
  let plainText = '';
  const append = (chunk: string) => {
    if (!chunk) return;
    plainText += chunk;
    const previous = beats.at(-1);
    if (previous?.kind === 'text') previous.text += chunk;
    else beats.push({ kind: 'text', text: chunk });
  };
  const parseProse = (prose: string) => {
    let cursor = 0;
    for (const match of prose.matchAll(TAGS)) {
      const { action, expression, wide } = match.groups ?? {};
      const body = action ?? expression ?? wide;
      if (body === undefined || [...body].length > AVATAR_TAG_MAX_LENGTH) continue;
      const end = match.index + match[0].length;
      if (action !== undefined) {
        const terms = body.split(/[,，、]/u).map((term) => term.trim());
        if (!terms.every(isAvatarLabel)) continue;
        const recognized = terms.map((term) => actions.get(term.toLowerCase()));
        if (!recognized.every((label) => label !== undefined)) {
          dropped.push(...terms.filter((_term, index) => recognized[index] === undefined));
          continue;
        }
        append(prose.slice(cursor, match.index));
        beats.push({ kind: 'action', actions: recognized });
      } else {
        const before = prose.charAt(match.index - 1);
        const after = prose.charAt(end);
        // Latin identifiers can take type arguments. CJK prose commonly omits spaces.
        if (/[\p{Script=Latin}0-9_$<＜]/u.test(before) || /[>＞]/u.test(after)) continue;
        const recognized = expressions.get(body.toLowerCase());
        if (recognized === undefined) {
          if (isAvatarLabel(body)) dropped.push(body);
          continue;
        }
        append(prose.slice(cursor, match.index));
        beats.push({ kind: 'expression', expression: recognized, offset: plainText.length });
      }
      cursor = end;
    }
    append(prose.slice(cursor));
  };

  let cursor = 0;
  for (const { start, end } of fencedBlocks(text)) {
    parseProse(text.slice(cursor, start));
    append(text.slice(start, end));
    cursor = end;
  }
  parseProse(text.slice(cursor));
  return { beats, plainText, dropped };
}

export function stripAvatarScriptTags(text: string, vocab?: AvatarVocab): string {
  return parseAvatarScript(text, vocab).plainText;
}
