/** Photo metadata for the owner's apps and scripts. Image bytes stay on Planespotters. */

const SOURCE = 'https://api.planespotters.net/pub/photos';
const DEFAULT_USER_AGENT = 'Jetphotos-API/2.0.0 (+https://github.com/devargon/Jetphotos-API)';
const DEFAULT_CACHE_TTL_SECONDS = 21600;
const POTD_REGISTRATIONS = ['D-AIMA', 'N764YX', 'EI-HMY', 'A7-BEE', 'PH-NXH', 'B-50033'];
const lookupInFlight = new Map();
const potdInFlight = new Map();
let rateLimitedUntil = 0;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Expose-Headers': 'X-Cache, Retry-After',
};

export default {
  async fetch(request, env = {}) {
    const response = await handleRequest(request, env);
    return request.method === 'HEAD'
      ? new Response(null, { status: response.status, headers: response.headers })
      : response;
  },
};

async function handleRequest(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ error: 'Method not allowed' }, 405);
  }

  const url = new URL(request.url);
  if (url.pathname === '/health') return json({ ok: true, provider: 'planespotters' });
  if (!env.API_TOKEN) return json({ error: 'API_TOKEN is not configured' }, 503);
  if (request.headers.get('Authorization') !== `Bearer ${env.API_TOKEN}`) {
    return json({ error: 'Unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' });
  }

  try {
    if (url.pathname === '/potd') return await handlePotd(url, env);
    if (url.pathname === '/' || url.pathname === '/search') return await handleSearch(url, env);
    return json({ error: 'Not found', endpoints: ['/health', '/search', '/potd'] }, 404);
  } catch (error) {
    return json({ error: 'API error', details: error instanceof Error ? error.message : String(error) }, 500);
  }
}

async function handleSearch(url, env) {
  const params = url.searchParams;
  const allowed = new Set(['registration', 'reg', 'hex', 'keywords', 'keywords-type', 'keywords-contain']);
  for (const key of params.keys()) {
    if (!allowed.has(key) || params.getAll(key).length !== 1) {
      return json({ error: `Unsupported or repeated parameter: ${key}` }, 400);
    }
  }

  const legacy = params.has('keywords');
  if (legacy && (params.get('keywords-type') !== 'registration' ||
      (params.has('keywords-contain') && params.get('keywords-contain') !== '0'))) {
    return json({ error: 'Only exact registration lookup is supported for keywords' }, 400);
  }
  if (!legacy && (params.has('keywords-type') || params.has('keywords-contain'))) {
    return json({ error: 'keywords-type and keywords-contain require keywords' }, 400);
  }

  const identifiers = [params.get('registration'), params.get('reg'), params.get('hex'), legacy ? params.get('keywords') : null]
    .filter(Boolean);
  if (identifiers.length !== 1) {
    return json({ error: 'Supply exactly one registration or hex' }, 400);
  }

  const kind = params.has('hex') ? 'hex' : 'reg';
  const identifier = identifiers[0].trim().toUpperCase();
  if (kind === 'hex' ? !/^[0-9A-F]{6}$/.test(identifier) : !/^[A-Z0-9-]{2,12}$/.test(identifier)) {
    return json({ error: `Invalid ${kind === 'hex' ? 'hex' : 'registration'}` }, 400);
  }

  const result = await lookupPhoto(url.origin, kind, identifier, env);
  if (result.error) return lookupError(result);
  return json({
    photos: result.photo ? [result.photo] : [],
    count: result.photo ? 1 : 0,
    ...(kind === 'reg' ? { registration: identifier } : { hex: identifier }),
    meta: { provider: 'planespotters', cached: result.cached },
  }, 200, {
    'X-Cache': result.cached ? 'HIT' : 'MISS',
    'Cache-Control': `private, max-age=${result.ttl}`,
  });
}

async function handlePotd(url, env) {
  const date = new Date().toISOString().slice(0, 10);
  const dayNumber = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86400000);
  const secondsUntilMidnight = Math.max(0, Math.floor((dayNumber + 1) * 86400 - Date.now() / 1000));
  const cache = caches.default;
  const cacheKey = new Request(`${url.origin}/__potd/planespotters/v1/${date}`);
  const cached = await cache.match(cacheKey);
  if (cached) return json(await cached.json(), 200, {
    'X-Cache': 'HIT', 'Cache-Control': `private, max-age=${secondsUntilMidnight}`,
  });

  if (potdInFlight.has(date)) return (await potdInFlight.get(date)).clone();
  const pending = findPotd(url.origin, env, date, dayNumber, secondsUntilMidnight, cache, cacheKey);
  potdInFlight.set(date, pending);
  try {
    return (await pending).clone();
  } finally {
    potdInFlight.delete(date);
  }
}

async function findPotd(origin, env, date, dayNumber, ttl, cache, cacheKey) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const registration = POTD_REGISTRATIONS[(dayNumber + attempt) % POTD_REGISTRATIONS.length];
    const result = await lookupPhoto(origin, 'reg', registration, env);
    if (result.error) return lookupError(result);
    if (!result.photo) continue;

    const body = { date, registration, photo: result.photo };
    await cache.put(cacheKey, new Response(JSON.stringify(body), {
      headers: { 'Cache-Control': `public, max-age=${ttl}` },
    }));
    return json(body, 200, { 'X-Cache': 'MISS', 'Cache-Control': `private, max-age=${ttl}` });
  }
  return json({ error: 'No daily photo found', date }, 502);
}

async function lookupPhoto(origin, kind, identifier, env) {
  const ttl = Math.min(parsePositiveInt(env.CACHE_TTL_SECONDS, DEFAULT_CACHE_TTL_SECONDS), 86400);
  const key = new Request(`${origin}/__planespotters/v1/${kind}/${identifier}`);
  const cached = await caches.default.match(key);
  if (cached) {
    const data = await cached.json();
    const remaining = Math.floor((data.expiresAt - Date.now()) / 1000);
    if (remaining > 0) return { photo: data.photo, cached: true, ttl: remaining };
  }

  const inFlightKey = key.url;
  if (lookupInFlight.has(inFlightKey)) return lookupInFlight.get(inFlightKey);
  const pending = fetchAndCachePhoto(key, kind, identifier, env, ttl);
  lookupInFlight.set(inFlightKey, pending);
  try {
    return await pending;
  } finally {
    lookupInFlight.delete(inFlightKey);
  }
}

async function fetchAndCachePhoto(key, kind, identifier, env, ttl) {
  if (Date.now() < rateLimitedUntil) {
    return { error: 'Planespotters rate limit cooldown is active', status: 429,
      retryAfter: Math.ceil((rateLimitedUntil - Date.now()) / 1000) };
  }

  let response;
  try {
    response = await fetch(`${SOURCE}/${kind}/${encodeURIComponent(identifier)}`, {
      headers: {
        'Accept': 'application/json',
        'User-Agent': env.PLANESPOTTERS_USER_AGENT || DEFAULT_USER_AGENT,
      },
    });
  } catch (error) {
    return { error: `Planespotters request failed: ${error instanceof Error ? error.message : String(error)}`, status: 502 };
  }

  if (!response.ok) {
    const retryAfter = response.status === 429
      ? Math.max(300, Number.parseInt(response.headers.get('Retry-After') || '', 10) || 0)
      : undefined;
    if (retryAfter) rateLimitedUntil = Date.now() + retryAfter * 1000;
    return { error: `Planespotters returned ${response.status}`, status: response.status === 429 ? 429 : 502,
      upstreamStatus: response.status, retryAfter };
  }

  let data;
  try {
    data = await response.json();
  } catch {
    return { error: 'Planespotters returned invalid JSON', status: 502 };
  }
  if (!data || !Array.isArray(data.photos) || data.error) {
    return { error: data?.error || 'Planespotters returned an invalid response', status: 502 };
  }

  const sourcePhoto = data.photos[0];
  if (sourcePhoto && (!sourcePhoto.id || !sourcePhoto.photographer || !sourcePhoto.link ||
      !sourcePhoto.thumbnail?.src || !sourcePhoto.thumbnail_large?.src)) {
    return { error: 'Planespotters returned incomplete photo metadata', status: 502 };
  }
  const photo = sourcePhoto ? {
    id: sourcePhoto.id,
    photoId: sourcePhoto.id,
    ...(kind === 'reg' ? { registration: identifier } : {}),
    thumbnail: sourcePhoto.thumbnail,
    thumbnail_large: sourcePhoto.thumbnail_large,
    thumbnailUrl: sourcePhoto.thumbnail.src,
    imageUrl: sourcePhoto.thumbnail_large.src,
    link: sourcePhoto.link,
    photoPageUrl: sourcePhoto.link,
    photographer: sourcePhoto.photographer,
  } : null;
  const cacheTtl = photo ? ttl : Math.min(ttl, 300);
  await caches.default.put(key, new Response(JSON.stringify({ photo, expiresAt: Date.now() + cacheTtl * 1000 }), {
    headers: { 'Cache-Control': `public, max-age=${cacheTtl}` },
  }));
  return { photo, cached: false, ttl: cacheTtl };
}

function lookupError(result) {
  return json({ error: result.error, ...(result.upstreamStatus ? { upstreamStatus: result.upstreamStatus } : {}) },
    result.status, result.retryAfter ? { 'Retry-After': String(result.retryAfter) } : {});
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', ...corsHeaders, ...extra },
  });
}

function parsePositiveInt(value, fallback) {
  const number = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}
