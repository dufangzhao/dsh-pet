#!/usr/bin/env node
import http from 'node:http';
import { readFileSync } from 'node:fs';

const token = readFileSync('.cache/qq-live-win/agent/operator-token', 'utf8').trim();

console.log('Testing with token:', token.substring(0, 20) + '...');
console.log('Token length:', token.length);

// 模拟 curl 的请求
const options = {
  hostname: '127.0.0.1',
  port: 4149,
  path: '/api/snapshot',
  method: 'GET',
  headers: {
    'Authorization': `Bearer ${token}`,
    'User-Agent': 'curl/8.13.0',
    'Accept': '*/*',
  },
};

const req = http.request(options, (res) => {
  console.log('Status:', res.statusCode);
  console.log('Headers:', res.headers);
  
  let body = '';
  res.on('data', (chunk) => body += chunk);
  res.on('end', () => {
    console.log('Body:', body);
  });
});

req.on('error', (err) => {
  console.error('Error:', err.message);
});

req.end();
