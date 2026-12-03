import { useEffect, useState } from 'react';

/**
 * 一秒一拍的时钟，只在真的有倒计时/耗时可见时走。
 *
 * 卡片自己不建计时器：审批、问答、活动条共用这一拍，卸载时不会留下孤儿 interval。
 */
export function useNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}
