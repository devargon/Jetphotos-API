import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker.js';

test('POTD limits fallback searches and pauses after a 429', async () => {
  const entries = new Map();
  globalThis.caches = { default: {
    match: async (key) => entries.get(key.url)?.clone(),
    put: async (key, response) => { entries.set(key.url, response.clone()); },
  } };
  globalThis.HTMLRewriter = class {
    on() { return this; }
    transform() { return { text: async () => '' }; }
  };

  let fetches = 0;
  globalThis.fetch = async () => {
    fetches++;
    return new Response('<html></html>');
  };
  const request = () => new Request('http://localhost:8787/potd');
  const empty = await worker.fetch(request(), {}, null);
  assert.equal(empty.status, 502);
  assert.equal(fetches, 2);

  fetches = 0;
  globalThis.fetch = async () => {
    fetches++;
    return new Response('Rate limit exceeded', { status: 429, headers: { 'Retry-After': '600' } });
  };
  const responses = await Promise.all([worker.fetch(request(), {}, null), worker.fetch(request(), {}, null)]);
  assert.deepEqual(responses.map((response) => response.status), [429, 429]);
  assert.equal(responses[0].headers.get('Retry-After'), '600');
  assert.equal(fetches, 1);

  const retry = await worker.fetch(request(), {}, null);
  assert.equal(retry.status, 429);
  assert.equal(fetches, 1);
});
