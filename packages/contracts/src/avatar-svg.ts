/**
 * Single-source SVG safety and dimension check shared by avatar pack validation
 * and desktop AvatarRegistry import. Pure ES/Web globals only (browser-safe).
 */

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
/** Markup that could execute code or fetch outside the pack when rendered. */
const SVG_BLOCKED_ELEMENTS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'audio',
  'video',
]);
const SVG_ENTITY = /&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/giu;
const SVG_NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

export interface AvatarSvgSize {
  readonly width: number;
  readonly height: number;
}

export interface AvatarSvgInspection {
  readonly error?: string;
  readonly size?: AvatarSvgSize;
}

interface SvgElement {
  /** Exact XML attribute names for namespace and viewBox checks. */
  readonly attributes: ReadonlyMap<string, string>;
}

interface ParsedSvg {
  readonly root?: SvgElement;
  readonly error?: string;
}

function localName(name: string): string {
  const colon = name.lastIndexOf(':');
  return (colon === -1 ? name : name.slice(colon + 1)).toLowerCase();
}

function decodeXmlEntities(value: string): string {
  return value.replace(
    SVG_ENTITY,
    (match: string, decimal?: string, hex?: string, named?: string) => {
      if (named !== undefined) return SVG_NAMED_ENTITIES[named.toLowerCase()] ?? match;
      const code = decimal !== undefined ? Number(decimal) : Number.parseInt(hex ?? '', 16);
      return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    },
  );
}

/** Lowercase and drop whitespace/control characters so `java\nscript:` is still caught. */
function normalized(value: string): string {
  let result = '';
  for (const character of value.toLowerCase()) {
    const code = character.codePointAt(0) ?? 0;
    if (code > 0x20 && code !== 0x7f) result += character;
  }
  return result;
}

/** Decode CSS comments and backslash escapes before checking for `@import` or external `url()`. */
function unescapeCss(value: string): string {
  return value
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(
      /\\(?:([0-9a-f]{1,6})(?:\r\n|[\t\n\f\r ])?|([^\r\n\f0-9a-f]))/giu,
      (match, hex, literal) => {
        if (typeof literal === 'string') return literal;
        const code = Number.parseInt(String(hex), 16);
        return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      },
    );
}

function checkExternalOrUnsafeUrl(target: string, context: string): string | undefined {
  if (/(?:javascript|vbscript):|data:(?:text\/html|image\/svg)/u.test(target))
    return `含被禁止的 URL：${context}`;
  if (/(?:https?|ftp|file):|\/\//u.test(target)) return `含外部 URL：${context}`;
  for (const match of target.matchAll(/url\(([^)]*)\)/gu)) {
    const rawTarget = (match[1] ?? '').replace(/^['"]|['"]$/gu, '');
    if (!rawTarget.startsWith('#')) return `含外部 URL：${context}`;
  }
  return undefined;
}

function checkStyleContent(content: string, context: string): string | undefined {
  const compact = normalized(unescapeCss(content));
  if (compact.includes('@import')) return `含外部样式 @import：${context}`;
  return checkExternalOrUnsafeUrl(compact, context);
}

function elementAttributes(
  text: string,
  start: number,
):
  | { end: number; attributes: Map<string, string>; selfClosing: boolean }
  | { error: string }
  | undefined {
  const attributes = new Map<string, string>();
  const seenLower = new Set<string>();
  let cursor = start;
  while (true) {
    while (cursor < text.length && /\s/u.test(text[cursor]!)) cursor++;
    if (cursor >= text.length) return undefined;
    if (text[cursor] === '>') return { end: cursor + 1, attributes, selfClosing: false };
    if (text[cursor] === '/') {
      if (text[cursor + 1] !== '>') return { error: '非法的自闭合标签' };
      return { end: cursor + 2, attributes, selfClosing: true };
    }
    const nameStart = cursor;
    while (cursor < text.length && !/[\s=/>]/u.test(text[cursor]!)) cursor++;
    const name = text.slice(nameStart, cursor);
    if (name === '') return { error: '属性名为空' };
    while (cursor < text.length && /\s/u.test(text[cursor]!)) cursor++;
    if (text[cursor] !== '=') return { error: `属性 ${name} 缺少值` };
    cursor++;
    while (cursor < text.length && /\s/u.test(text[cursor]!)) cursor++;
    const quote = text[cursor];
    if (quote !== '"' && quote !== "'") return { error: `属性 ${name} 的值未加引号` };
    const valueEnd = text.indexOf(quote, cursor + 1);
    if (valueEnd === -1) return { error: `属性 ${name} 的值未闭合` };
    const rawValue = text.slice(cursor + 1, valueEnd);
    if (rawValue.includes('<')) return { error: `属性 ${name} 的值含非法字符 <` };
    const lower = name.toLowerCase();
    if (seenLower.has(lower)) return { error: `重复属性 ${name}` };
    seenLower.add(lower);
    attributes.set(name, rawValue);
    cursor = valueEnd + 1;
  }
}

function parseSvg(source: string): ParsedSvg {
  let index = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const documentStart = index;
  const stack: string[] = [];
  const styleBuffers: string[] = [];
  let root: SvgElement | undefined;
  const fail = (error: string): ParsedSvg => (root === undefined ? { error } : { root, error });

  while (index < source.length) {
    if (source[index] !== '<') {
      const next = source.indexOf('<', index);
      const text = source.slice(index, next === -1 ? source.length : next);
      if (stack.length === 0 && text.trim() !== '')
        return fail(root === undefined ? '根元素前存在多余内容' : '根元素后存在多余内容');
      if (styleBuffers.length > 0) {
        styleBuffers[styleBuffers.length - 1] += decodeXmlEntities(text);
      }
      index = next === -1 ? source.length : next;
      continue;
    }
    if (source.startsWith('<?', index)) {
      const end = source.indexOf('?>', index + 2);
      if (end === -1) return fail('XML 声明未闭合');
      if (index !== documentStart || !/^xml(?:\s|$)/u.test(source.slice(index + 2, end)))
        return fail('SVG 不得包含处理指令');
      index = end + 2;
      continue;
    }
    if (source.startsWith('<!--', index)) {
      const end = source.indexOf('-->', index + 4);
      if (end === -1) return fail('注释未闭合');
      index = end + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', index)) {
      const end = source.indexOf(']]>', index + 9);
      if (end === -1) return fail('CDATA 未闭合');
      if (styleBuffers.length > 0) {
        styleBuffers[styleBuffers.length - 1] += source.slice(index + 9, end);
      }
      index = end + 3;
      continue;
    }
    if (source.startsWith('<!', index)) return fail('SVG 不得包含 DOCTYPE 或 ENTITY 声明');
    if (source.startsWith('</', index)) {
      const end = source.indexOf('>', index + 2);
      if (end === -1) return fail('结束标签未闭合');
      const name = source.slice(index + 2, end).trim();
      if (stack.length === 0 || stack[stack.length - 1] !== name)
        return fail(`元素标签不匹配: </${name}>`);
      stack.pop();
      if (localName(name) === 'style' && styleBuffers.length > 0) {
        const combined = styleBuffers.pop()!;
        const styleError = checkStyleContent(combined, '<style>');
        if (styleError !== undefined) return fail(styleError);
      }
      index = end + 1;
      continue;
    }

    let cursor = index + 1;
    const nameStart = cursor;
    while (cursor < source.length && !/[\s=/>]/u.test(source[cursor]!)) cursor++;
    const rawName = source.slice(nameStart, cursor);
    if (rawName === '') return fail('元素名为空');
    const parsed = elementAttributes(source, cursor);
    if (parsed === undefined) return fail(`元素未闭合: <${rawName}>`);
    if ('error' in parsed) return fail(parsed.error);
    index = parsed.end;

    const name = localName(rawName);
    if (SVG_BLOCKED_ELEMENTS.has(name)) return fail(`含被禁止的 <${name}> 元素`);
    for (const [attribute, value] of parsed.attributes) {
      const attrLocal = localName(attribute);
      if (attrLocal.startsWith('on')) return fail(`含被禁止的事件属性 ${attribute}`);
      // XML namespace declarations are strictly lowercase `xmlns` or `xmlns:<prefix>`.
      if (/^xmlns(?::[\w.-]+)?$/u.test(attribute)) continue;
      const decoded = decodeXmlEntities(value);
      if (attrLocal === 'style') {
        const styleError = checkStyleContent(decoded, attribute);
        if (styleError !== undefined) return fail(styleError);
        continue;
      }
      const target = normalized(decoded);
      const cssTarget = normalized(unescapeCss(decoded));
      const unsafe =
        checkExternalOrUnsafeUrl(target, attribute) ??
        checkExternalOrUnsafeUrl(cssTarget, attribute);
      if (unsafe !== undefined) return fail(unsafe);
      if ((attrLocal === 'href' || attrLocal === 'src') && target !== '' && !target.startsWith('#'))
        return fail(`含外部 URL：${attribute}`);
    }

    if (root === undefined) {
      if (!/^(?:[\w.-]+:)?svg$/u.test(rawName))
        return fail(`根元素必须是 <svg>，实际为 <${rawName}>`);
      const prefix = rawName.includes(':') ? rawName.slice(0, rawName.indexOf(':')) : null;
      const namespaceAttr = prefix === null ? 'xmlns' : `xmlns:${prefix}`;
      if (parsed.attributes.get(namespaceAttr) !== SVG_NAMESPACE)
        return fail(`根元素缺少 SVG 命名空间声明 (${namespaceAttr}="${SVG_NAMESPACE}")`);
      root = { attributes: parsed.attributes };
    } else if (stack.length === 0) return fail('SVG 只能有一个根元素');
    if (!parsed.selfClosing) {
      stack.push(rawName);
      if (name === 'style') styleBuffers.push('');
    }
  }

  if (stack.length > 0) return fail(`元素未闭合: <${stack[stack.length - 1]}>`);
  if (root === undefined) return fail('缺少 <svg> 根元素');
  return { root };
}

function positiveLength(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:px)?$/u.test(text)) return undefined;
  const number = Number(text.replace(/px$/u, ''));
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function parseViewBox(root: SvgElement): AvatarSvgSize | undefined {
  const viewBox = root.attributes.get('viewBox')?.trim();
  if (viewBox === undefined || viewBox === '') return undefined;
  const values = viewBox.split(/[\s,]+/u).map(Number);
  if (values.length !== 4 || !values.every(Number.isFinite)) return undefined;
  const width = values[2]!;
  const height = values[3]!;
  return width > 0 && height > 0 ? { width, height } : undefined;
}

function svgSize(root: SvgElement): AvatarSvgSize | undefined {
  const widthValue = root.attributes.get('width')?.trim();
  const heightValue = root.attributes.get('height')?.trim();
  if (widthValue !== undefined || heightValue !== undefined) {
    const viewBox = parseViewBox(root);
    const width =
      widthValue === undefined || widthValue.endsWith('%')
        ? viewBox?.width
        : positiveLength(widthValue);
    const height =
      heightValue === undefined || heightValue.endsWith('%')
        ? viewBox?.height
        : positiveLength(heightValue);
    return width !== undefined && height !== undefined && width > 0 && height > 0
      ? { width, height }
      : undefined;
  }
  return parseViewBox(root);
}

/** Validate an avatar SVG file and extract its explicit positive dimensions. */
export function inspectSafeAvatarSvg(bytes: Uint8Array): AvatarSvgInspection {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { error: 'SVG 不是合法的 UTF-8' };
  }
  const parsed = parseSvg(text);
  if (parsed.error !== undefined) return { error: parsed.error };
  const size = svgSize(parsed.root!);
  return size === undefined ? {} : { size };
}
