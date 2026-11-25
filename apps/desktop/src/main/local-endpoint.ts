/**
 * Whether a saved endpoint names this machine, so the bundled local Agent serves it.
 * `mode` cannot answer this: any non-empty baseUrl is `remote`, including a loopback one.
 */
export function pointsToLocalAgent(baseUrl: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(?:\/|$)/.test(baseUrl);
}
