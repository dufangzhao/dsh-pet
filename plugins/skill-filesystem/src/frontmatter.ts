/**
 * Strict `SKILL.md` frontmatter parsing for the agentskills.io format.
 *
 * The parser only implements the small YAML subset skill authors actually use:
 * top-level `key: value` lines, quoted and plain scalars, folded/literal block
 * scalars and ignored nested maps such as `metadata:`. Everything else is
 * rejected instead of guessed, so a broken skill never silently becomes a
 * half-valid catalog entry.
 */

import { isSkillName } from '@pet/contracts';

export const SKILL_FILE_MAX_BYTES = 64 * 1024;
export const SKILL_DESCRIPTION_MAX_LENGTH = 1024;
export const SKILL_LICENSE_MAX_LENGTH = 128;
/**
 * The agentskills.io field bound, which is also what `AGENT_SKILL_CATALOG_ENTRY_SCHEMA`
 * accepts downstream. Keeping the tighter limit here avoids publishing a catalog
 * entry the service cannot validate.
 */
export const SKILL_COMPATIBILITY_MAX_LENGTH = 500;

export interface SkillFrontmatter {
  readonly name: string;
  readonly description: string;
  readonly license?: string;
  readonly compatibility?: string;
}

export interface SkillDocument {
  readonly frontmatter: SkillFrontmatter;
  readonly body: string;
}

export type SkillParseResult =
  | { readonly ok: true; readonly document: SkillDocument }
  | { readonly ok: false; readonly error: string };

type ParsedYaml =
  | { readonly ok: true; readonly values: ReadonlyMap<string, string> }
  | { readonly ok: false; readonly error: string };

interface BlockIndicator {
  readonly folded: boolean;
  readonly indent: number | undefined;
}

const FRONTMATTER_FIELDS = new Set(['name', 'description', 'license', 'compatibility']);
const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;
const BLOCK_INDICATOR = /^([|>])([+-]?)([1-9]?)([+-]?)(?:[ \t]+#.*)?$/;

function failure(error: string): SkillParseResult {
  return { ok: false, error };
}

function yamlFailure(error: string): ParsedYaml {
  return { ok: false, error };
}

function summarize(line: string): string {
  const text = line.trim();
  return text.length > 60 ? `${text.slice(0, 60)}...` : text;
}

function indentWidth(line: string): number {
  let width = 0;
  while (width < line.length && line[width] === ' ') width += 1;
  return width;
}

function characterCount(value: string): number {
  return [...value].length;
}

/** Folds consecutive scalar lines the way YAML `>` does, keeping blank-line breaks. */
function foldLines(lines: readonly string[]): string {
  let output = '';
  let blanks = 0;
  let started = false;
  for (const line of lines) {
    if (line === '') {
      blanks += 1;
      continue;
    }
    if (started) output += blanks > 0 ? '\n'.repeat(blanks) : ' ';
    output += line;
    blanks = 0;
    started = true;
  }
  return output;
}

function literalLines(lines: readonly string[]): string {
  return lines.join('\n');
}

function readIndentedLines(
  lines: readonly string[],
  start: number,
): { readonly content: readonly string[]; readonly next: number } {
  let index = start;
  const content: string[] = [];
  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (line.trim() === '') {
      content.push('');
      index += 1;
      continue;
    }
    if (line.startsWith(' ') || line.startsWith('\t')) {
      if (line.trimStart().startsWith('#')) {
        index += 1;
        continue;
      }
      content.push(line.trim());
      index += 1;
      continue;
    }
    break;
  }
  // Blank lines before the next top-level key are separators, not content.
  while (content.length > 0 && content[content.length - 1] === '') content.pop();
  return { content, next: index };
}

function readBlockScalar(
  lines: readonly string[],
  start: number,
  indicator: BlockIndicator,
): { readonly value: string; readonly next: number } {
  let index = start;
  let minimumIndent = indicator.indent;
  if (minimumIndent === undefined) {
    for (let cursor = start; cursor < lines.length; cursor += 1) {
      const line = lines[cursor] ?? '';
      if (line.trim() === '') continue;
      minimumIndent = indentWidth(line);
      break;
    }
  }
  if (minimumIndent === undefined || minimumIndent === 0) {
    return { value: '', next: start };
  }

  const content: string[] = [];
  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (line.trim() === '') {
      content.push('');
      index += 1;
      continue;
    }
    const width = indentWidth(line);
    if (width < minimumIndent) break;
    content.push(line.slice(minimumIndent));
    index += 1;
  }
  while (content.length > 0 && content[content.length - 1] === '') content.pop();
  return {
    value: indicator.folded ? foldLines(content) : literalLines(content),
    next: index,
  };
}

function unquoteSingle(value: string): string | null {
  let index = 1;
  let output = '';
  while (index < value.length) {
    const character = value[index];
    if (character === "'") {
      if (value[index + 1] === "'") {
        output += "'";
        index += 2;
        continue;
      }
      const rest = value.slice(index + 1).trim();
      if (rest.length > 0 && !rest.startsWith('#')) return null;
      return output;
    }
    output += character;
    index += 1;
  }
  return null;
}

function unquoteDouble(value: string): string | null {
  let output = '';
  for (let index = 1; index < value.length; index += 1) {
    const character = value[index];
    if (character === '"') {
      const rest = value.slice(index + 1).trim();
      if (rest.length > 0 && !rest.startsWith('#')) return null;
      return output;
    }
    if (character !== '\\') {
      output += character;
      continue;
    }
    index += 1;
    const escape = value[index];
    switch (escape) {
      case 'n':
        output += '\n';
        break;
      case 't':
        output += '\t';
        break;
      case 'r':
        output += '\r';
        break;
      case '"':
        output += '"';
        break;
      case '\\':
        output += '\\';
        break;
      case '/':
        output += '/';
        break;
      case '0':
        output += '\0';
        break;
      case 'x': {
        const hex = value.slice(index + 1, index + 3);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
        output += String.fromCharCode(Number.parseInt(hex, 16));
        index += 2;
        break;
      }
      case 'u': {
        const hex = value.slice(index + 1, index + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
        output += String.fromCharCode(Number.parseInt(hex, 16));
        index += 4;
        break;
      }
      default:
        return null;
    }
  }
  return null;
}

function parsePlainScalar(value: string): string {
  return value.replace(/[ \t]+#.*$/, '').trim();
}

function parseBlockIndicator(value: string): BlockIndicator | null {
  const match = BLOCK_INDICATOR.exec(value);
  if (match === null) return null;
  if ((match[2] ?? '') !== '' && (match[4] ?? '') !== '') return null;
  return {
    folded: match[1] === '>',
    indent: (match[3] ?? '') === '' ? undefined : Number(match[3]),
  };
}

function parseYaml(lines: readonly string[]): ParsedYaml {
  const values = new Map<string, string>();
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (line.trim() === '') {
      index += 1;
      continue;
    }
    if (line.trimStart().startsWith('#')) {
      index += 1;
      continue;
    }
    if (line.startsWith(' ') || line.startsWith('\t')) {
      return yamlFailure(`Unexpected frontmatter indentation: ${summarize(line)}`);
    }

    const separator = line.indexOf(':');
    if (separator < 1) return yamlFailure(`Invalid frontmatter line: ${summarize(line)}`);
    const key = line.slice(0, separator).trim();
    if (!KEY_PATTERN.test(key)) return yamlFailure(`Invalid frontmatter key: ${summarize(key)}`);
    const remainder = line.slice(separator + 1);
    if (remainder !== '' && !remainder.startsWith(' ') && !remainder.startsWith('\t')) {
      return yamlFailure(`Invalid frontmatter line: ${summarize(line)}`);
    }
    if (values.has(key)) return yamlFailure(`Duplicate frontmatter field: ${key}`);

    const raw = remainder.trim();
    let value: string;
    if (raw.startsWith('|') || raw.startsWith('>')) {
      const indicator = parseBlockIndicator(raw);
      if (indicator === null) return yamlFailure(`Invalid block scalar for "${key}"`);
      const block = readBlockScalar(lines, index + 1, indicator);
      value = block.value;
      index = block.next;
    } else if (raw.startsWith("'")) {
      const quoted = unquoteSingle(raw);
      if (quoted === null) return yamlFailure(`Unterminated quoted value for "${key}"`);
      value = quoted;
      index += 1;
    } else if (raw.startsWith('"')) {
      const quoted = unquoteDouble(raw);
      if (quoted === null) return yamlFailure(`Unterminated quoted value for "${key}"`);
      value = quoted;
      index += 1;
    } else if (raw === '' || raw.startsWith('#')) {
      const continuation = readIndentedLines(lines, index + 1);
      value = FRONTMATTER_FIELDS.has(key) ? foldLines(continuation.content) : '';
      index = continuation.next;
    } else {
      const continuation = readIndentedLines(lines, index + 1);
      value =
        continuation.content.length === 0
          ? parsePlainScalar(raw)
          : foldLines([parsePlainScalar(raw), ...continuation.content]);
      index = continuation.next;
    }

    values.set(key, value.trim());
  }
  return { ok: true, values };
}

function optionalField(values: ReadonlyMap<string, string>, key: string): string | undefined {
  const value = values.get(key)?.trim();
  return value === undefined || value.length === 0 ? undefined : value;
}

function validate(
  values: ReadonlyMap<string, string>,
  folderName: string,
  body: string,
): SkillParseResult {
  const name = values.get('name')?.trim() ?? '';
  if (name.length === 0) return failure('Skill "name" is required');
  if (!isSkillName(name)) {
    return failure('Skill "name" must match ^[a-z0-9][a-z0-9-]{0,63}$');
  }
  if (name !== folderName) {
    return failure(`Skill "name" "${name}" must match its folder name "${folderName}"`);
  }

  const description = values.get('description')?.trim() ?? '';
  if (description.length === 0) return failure('Skill "description" is required');
  if (characterCount(description) > SKILL_DESCRIPTION_MAX_LENGTH) {
    return failure(
      `Skill "description" must not exceed ${SKILL_DESCRIPTION_MAX_LENGTH} characters`,
    );
  }
  if (description.includes('<') || description.includes('>')) {
    return failure('Skill "description" must not contain "<" or ">"');
  }

  const license = optionalField(values, 'license');
  if (license !== undefined && characterCount(license) > SKILL_LICENSE_MAX_LENGTH) {
    return failure(`Skill "license" must not exceed ${SKILL_LICENSE_MAX_LENGTH} characters`);
  }
  const compatibility = optionalField(values, 'compatibility');
  if (
    compatibility !== undefined &&
    characterCount(compatibility) > SKILL_COMPATIBILITY_MAX_LENGTH
  ) {
    return failure(
      `Skill "compatibility" must not exceed ${SKILL_COMPATIBILITY_MAX_LENGTH} characters`,
    );
  }

  return {
    ok: true,
    document: {
      frontmatter: {
        name,
        description,
        ...(license === undefined ? {} : { license }),
        ...(compatibility === undefined ? {} : { compatibility }),
      },
      body,
    },
  };
}

/**
 * Parses an already decoded `SKILL.md` for the folder it lives in.
 *
 * The returned body is the Markdown after the closing delimiter, untouched
 * except for frontmatter removal.
 */
export function parseSkillFrontmatter(text: string, folderName: string): SkillParseResult {
  const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (Buffer.byteLength(withoutBom, 'utf8') > SKILL_FILE_MAX_BYTES) {
    return failure(`SKILL.md must not exceed ${SKILL_FILE_MAX_BYTES} bytes`);
  }

  const lines = withoutBom.replace(/\r\n?/g, '\n').split('\n');
  if ((lines[0] ?? '').trimEnd() !== '---') {
    return failure('SKILL.md must start with a YAML frontmatter block');
  }

  let closing = -1;
  for (let index = 1; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').trimEnd();
    if (line === '---' || line === '...') {
      closing = index;
      break;
    }
  }
  if (closing < 0) return failure('SKILL.md frontmatter is not closed');

  const parsed = parseYaml(lines.slice(1, closing));
  if (!parsed.ok) return failure(parsed.error);

  const body = lines.slice(closing + 1).join('\n');
  if (body.trim().length === 0) return failure('SKILL.md Markdown body is empty');
  return validate(parsed.values, folderName, body);
}

/** Decodes raw bytes strictly, so invalid UTF-8 never becomes a half-parsed skill. */
export function parseSkillFile(bytes: Uint8Array, folderName: string): SkillParseResult {
  if (bytes.byteLength > SKILL_FILE_MAX_BYTES) {
    return failure(`SKILL.md must not exceed ${SKILL_FILE_MAX_BYTES} bytes`);
  }
  let text: string;
  try {
    // A leading U+FEFF stays in `text` and `parseSkillFrontmatter` strips it.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (_error) {
    return failure('SKILL.md must be valid UTF-8');
  }
  return parseSkillFrontmatter(text, folderName);
}
