#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const token = readFileSync('.cache/qq-live-win/agent/operator-token', 'utf8').trim();
const baseUrl = 'http://127.0.0.1:4149';

console.log('Token:', token.substring(0, 20) + '...');
console.log('Token length:', token.length);

// 完全复制 local.mjs 的 snapshot 函数
async function snapshot(token) {
  const response = await fetch(`${baseUrl}/api/snapshot`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`snapshot returned HTTP ${response.status}`);
  return (await response.json()).value;
}

try {
  const view = await snapshot(token);
  console.log('Success! Agent status:', view.agent?.status);
  console.log('Plugins:', view.plugins.length);
} catch (err) {
  console.error('Failed:', err.message);
  // 也尝试不用 timeout
  console.log('\nRetrying without timeout...');
  const response = await fetch(`${baseUrl}/api/snapshot`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  console.log('Status:', response.status);
  const result = await response.json();
  console.log('Result:', JSON.stringify(result, null, 2));
}
