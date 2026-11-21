import { readFileSync } from 'node:fs';
import path from 'node:path';

const dataDirectory = path.resolve('.cache/qq-live-win/agent');
const tokenPath = path.join(dataDirectory, 'operator-token');
const baseUrl = 'http://127.0.0.1:4149';

const token = readFileSync(tokenPath, 'utf8').trim();

console.log('=== Debug Info ===');
console.log('Token from file:', token);
console.log('Token length:', token.length);
console.log('Token bytes:', Buffer.from(token).length);
console.log('Authorization header:', `Bearer ${token}`);
console.log('Authorization header length:', `Bearer ${token}`.length);
console.log('');

async function snapshot(token) {
  const headers = { Authorization: `Bearer ${token}` };
  console.log('Fetching with headers:', headers);
  
  const response = await fetch(`${baseUrl}/api/snapshot`, {
    headers,
    signal: AbortSignal.timeout(5000),
  });
  
  console.log('Response status:', response.status);
  console.log('Response headers:', Object.fromEntries(response.headers.entries()));
  
  if (!response.ok) {
    const body = await response.text();
    console.log('Response body:', body);
    throw new Error(`snapshot returned HTTP ${response.status}`);
  }
  return (await response.json()).value;
}

try {
  const view = await snapshot(token);
  console.log('\nSuccess!');
  console.log('Agent:', view.agent?.status);
} catch (err) {
  console.error('\nFailed:', err.message);
}
