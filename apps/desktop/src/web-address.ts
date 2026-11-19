export const hasControls = (text: string): boolean =>
  [...text].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 32 || code === 127;
  });

/** User-configured browser destinations contain a host and optional path. */
export function parseWebAddress(input: string): URL | null {
  if (
    input.length > 2048 ||
    !/^https?:\/\/[^/@?#]+(?:\/|$)/i.test(input) ||
    /[\s\\?#]/.test(input) ||
    hasControls(input)
  )
    return null;
  try {
    const url = new URL(input);
    // Main stores the canonical address, which must also be readable on restart.
    return url.href.length <= 2048 ? url : null;
  } catch {
    return null;
  }
}
