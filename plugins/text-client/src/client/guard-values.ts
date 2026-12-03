export type Fields = Readonly<Record<string, unknown>>;

export const isRecord = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isText = (value: unknown): value is string => typeof value === 'string';
export const isFlag = (value: unknown): value is boolean => typeof value === 'boolean';
export const isInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value);
export const isCount = (value: unknown): value is number => isInteger(value) && value >= 0;

export const hasControl = (value: string, last = 127): boolean =>
  [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || (code >= 127 && code <= last);
  });

export function boundedText(value: unknown, max: number, min = 1): value is string {
  if (!isText(value) || value.length < min || value.length > max * 2) return false;
  const length = Array.from(value).length;
  return length >= min && length <= max;
}

export function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return isText(value) && (values as readonly string[]).includes(value);
}

export function parseList<T>(value: unknown, parse: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const items: T[] = [];
  for (const item of value) {
    const parsed = parse(item);
    if (parsed === null) return null;
    items.push(parsed);
  }
  return items;
}

export function parseUniqueList<T>(
  value: unknown,
  parse: (item: unknown) => T | null,
  key: (item: T) => string,
  max = Number.MAX_SAFE_INTEGER,
): T[] | null {
  if (!Array.isArray(value) || value.length > max) return null;
  const entries = parseList(value, parse);
  return entries && new Set(entries.map(key)).size === entries.length ? entries : null;
}
