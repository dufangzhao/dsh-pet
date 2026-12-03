/** 倒计时只做提示，不代替服务端的过期判定：归零不等于卡片可以自己消失。 */
export function secondsLeft(expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 1000));
}
