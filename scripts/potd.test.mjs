import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker.js';

const env = { API_TOKEN: 'test-token' };
const photo = {
  id: '12345',
  thumbnail: { src: 'https://t.plnspttrs.net/12345_t.jpg', size: { width: 200, height: 120 } },
  thumbnail_large: { src: 'https://t.plnspttrs.net/12345_280.jpg', size: { width: 467, height: 280 } },
  link: 'https://www.planespotters.net/photo/12345/example?utm_source=api',
  photographer: 'Test Photographer',
};

function resetCache() {
  const entries = new Map();
  globalThis.caches = { default: {
    match: async (key) => entries.get(key.url)?.clone(),
    put: async (key, response) => { entries.set(key.url, response.clone()); },
  } };
}

function request(path, token = 'test-token', method = 'GET') {
  return new Request(`http://localhost:8787${path}`, {
    method, headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

test('photo routes require a token and exact supported identifiers', async () => {
  resetCache();
  assert.equal((await worker.fetch(request('/health', null), env)).status, 200);
  assert.equal((await worker.fetch(request('/search?registration=D-AIMA', null), env)).status, 401);
  assert.equal((await worker.fetch(request('/search?aircraft=Airbus+A320'), env)).status, 400);
  assert.equal((await worker.fetch(request('/search?keywords=D-AIMA&keywords-type=registration&keywords-contain=3'), env)).status, 400);
  assert.equal((await worker.fetch(request('/search?hex=bad'), env)).status, 400);
  assert.equal((await worker.fetch(request('/search?registration=D-AIMA&hex=4CA87C'), env)).status, 400);
  assert.equal((await worker.fetch(request('/potd'), {})).status, 503);
});

test('registration and hex lookups retain Planespotters URLs and cache metadata', async () => {
  resetCache();
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, userAgent: options.headers['User-Agent'] });
    return Response.json({ photos: [photo] });
  };

  const first = await worker.fetch(request('/search?registration=D-AIMA'), env);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('X-Cache'), 'MISS');
  assert.equal(first.headers.get('Access-Control-Allow-Origin'), '*');
  assert.match(first.headers.get('Cache-Control'), /^private/);
  const data = await first.json();
  assert.equal(data.count, 1);
  assert.equal(data.photos[0].photoId, photo.id);
  assert.equal(data.photos[0].registration, 'D-AIMA');
  assert.equal(data.photos[0].imageUrl, photo.thumbnail_large.src);
  assert.equal(data.photos[0].photoPageUrl, photo.link);
  assert.equal(calls[0].url, 'https://api.planespotters.net/pub/photos/reg/D-AIMA');
  assert.match(calls[0].userAgent, /Jetphotos-API\/2\.0\.0/);

  const second = await worker.fetch(request('/search?registration=D-AIMA'), env);
  assert.equal(second.headers.get('X-Cache'), 'HIT');
  assert.equal(calls.length, 1);

  const hex = await worker.fetch(request('/search?hex=4CA87C'), env);
  assert.equal(hex.status, 200);
  assert.equal(calls[1].url, 'https://api.planespotters.net/pub/photos/hex/4CA87C');
});

test('daily photo shares concurrent lookup and is cached until midnight', async () => {
  resetCache();
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ photos: [photo] });
  };

  const [first, second] = await Promise.all([
    worker.fetch(request('/potd'), env), worker.fetch(request('/potd'), env),
  ]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(calls, 1);
  const data = await first.json();
  assert.equal(data.date, new Date().toISOString().slice(0, 10));
  assert.equal(data.photo.photoId, photo.id);
  assert.equal(data.photo.imageUrl, photo.thumbnail_large.src);

  const cached = await worker.fetch(request('/potd'), env);
  assert.equal(cached.headers.get('X-Cache'), 'HIT');
  assert.equal(calls, 1);
  const head = await worker.fetch(request('/potd', 'test-token', 'HEAD'), env);
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('daily photo tries one fallback after an empty result', async () => {
  resetCache();
  let calls = 0;
  globalThis.fetch = async () => Response.json({ photos: ++calls === 1 ? [] : [photo] });
  const response = await worker.fetch(request('/potd'), env);
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
});

test('429 pauses new upstream requests and preserves Retry-After', async () => {
  resetCache();
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response('Rate limit exceeded', { status: 429, headers: { 'Retry-After': '600' } });
  };
  const first = await worker.fetch(request('/search?registration=D-AIMA'), env);
  assert.equal(first.status, 429);
  assert.equal(first.headers.get('Retry-After'), '600');
  const second = await worker.fetch(request('/search?registration=N764YX'), env);
  assert.equal(second.status, 429);
  assert.equal(calls, 1);
});
