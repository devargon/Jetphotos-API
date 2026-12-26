#!/usr/bin/env node
const base = (process.env.API_BASE || 'http://127.0.0.1:8787').replace(/\/$/, '');
const token = process.env.API_TOKEN;
if (!token) throw new Error('Set API_TOKEN to the value in .dev.vars');
const headers = { Authorization: `Bearer ${token}` };

const health = await fetch(`${base}/health`);
if (!health.ok || !(await health.json()).ok) throw new Error('Health check failed');

const unauthorized = await fetch(`${base}/search?registration=D-AIMA`);
if (unauthorized.status !== 401) throw new Error('Photo lookup did not require a token');

const search = await fetch(`${base}/search?registration=D-AIMA`, { headers });
const data = await search.json();
if (!search.ok || data.count !== 1 || !data.photos[0]?.photographer || !data.photos[0]?.link ||
    !data.photos[0]?.thumbnail_large?.src) {
  throw new Error(`Registration lookup failed: ${JSON.stringify(data)}`);
}
const repeatedSearch = await fetch(`${base}/search?registration=D-AIMA`, { headers });
if (repeatedSearch.headers.get('X-Cache') !== 'HIT') throw new Error('Registration lookup was not cached');

const potd = await fetch(`${base}/potd`, { headers });
const daily = await potd.json();
if (!potd.ok || daily.date !== new Date().toISOString().slice(0, 10) ||
    !daily.registration || !daily.photo?.photographer || !daily.photo?.link) {
  throw new Error(`Daily photo failed: ${JSON.stringify(daily)}`);
}
const repeatedPotd = await fetch(`${base}/potd`, { headers });
if (repeatedPotd.headers.get('X-Cache') !== 'HIT') throw new Error('Daily photo was not cached');
const head = await fetch(`${base}/potd`, { method: 'HEAD', headers });
if (!head.ok || await head.text() !== '') throw new Error('Daily photo HEAD failed');

console.log('PASS: Planespotters registration lookup and daily photo', daily.date, daily.registration);
