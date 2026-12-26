# Aircraft Photo API

This repo keeps its historical `jetphotos-api` process name, but now reads photo metadata from the [Planespotters.net Photo API](https://www.planespotters.net/photo/api). It is for the owner's websites, apps, and scripts. It does not fetch, store, or proxy image files.

Planespotters provides a photo for a known registration or ICAO hex. It does not provide the former JetPhotos search by aircraft type, airline, photographer, likes, or page number. Unsupported search parameters return HTTP 400 instead of silently returning different results.

## Set up

```bash
npm ci
cp .dev.vars.example .dev.vars
# Edit .dev.vars: set API_TOKEN to a long random value and set a contact-bearing User-Agent.
npm start
```

Wrangler reads `.dev.vars` when started locally or under PM2. Keep this file private; it is ignored by Git. `API_TOKEN` is required for all photo routes. `/health` remains available without a token. The API accepts requests from any origin and location, but only clients with the token can read photo data. Keep the token in your server-side app or scripts; a token embedded in public browser JavaScript is visible to visitors.

On Ubuntu, you can generate a token with `openssl rand -hex 32`. The default User-Agent identifies this project and its GitHub URL; set `PLANESPOTTERS_USER_AGENT` to your own app name and contact URL or email if you deploy a fork.

```bash
pm2 restart jetphotos-api
pm2 logs jetphotos-api --lines 50
```

`npm start` uses Wrangler on port 8787. If your Caddy route strips `/jetphotos`, the public base is `https://sf.nogra.app/jetphotos`; the local base remains `http://127.0.0.1:8787`.

## API

Send `Authorization: Bearer <API_TOKEN>` with each photo request. `GET` and `HEAD` are supported; `OPTIONS` supports browser preflight.

### `GET /search?registration=D-AIMA`

### `GET /search?hex=4CA87C`

`GET /?registration=...` and `GET /?hex=...` are equivalent. For older callers, `?keywords=D-AIMA&keywords-type=registration&keywords-contain=0` also performs an exact registration lookup. A missing photo returns `200` with `photos: []` and `count: 0`.

```json
{
  "registration": "D-AIMA",
  "photos": [{
    "id": "1964074",
    "photoId": "1964074",
    "registration": "D-AIMA",
    "thumbnail": { "src": "https://t.plnspttrs.net/..._t.jpg", "size": { "width": 200, "height": 113 } },
    "thumbnail_large": { "src": "https://t.plnspttrs.net/..._280.jpg", "size": { "width": 498, "height": 280 } },
    "link": "https://www.planespotters.net/photo/1964074/...?utm_source=api",
    "photographer": "FLX.Aviation"
  }],
  "count": 1,
  "meta": { "provider": "planespotters", "cached": false }
}
```

These are thumbnails, not full-resolution photos. For older clients, `photoId`, `thumbnailUrl`, `imageUrl`, and `photoPageUrl` are also present; `imageUrl` is the large thumbnail URL. Use the returned image and link URLs unchanged. Display the photographer's name visibly beside the image, and link the thumbnail to `link`.

### `GET /potd`

Returns a deterministic daily pick for the current UTC date. This is **our selection**, not Planespotters' Editor's Choice or an official photo of the day. It rotates through six registrations checked for live photos and tries one more if the day's registration has no photo. The choice is cached until midnight UTC.

```json
{
  "date": "2026-12-27",
  "registration": "D-AIMA",
  "photo": { "id": "1964074", "thumbnail": {}, "thumbnail_large": {}, "link": "https://www.planespotters.net/photo/...", "photographer": "FLX.Aviation" }
}
```

The example illustrates the shape; today's registration and photo will vary. Image and photo links are returned exactly as supplied by Planespotters.

### `GET /health`

Returns `{"ok":true,"provider":"planespotters"}` without contacting Planespotters.

## Check the running API

```bash
curl -i -H "Authorization: Bearer YOUR_TOKEN" 'http://127.0.0.1:8787/search?registration=D-AIMA'
curl -i -H "Authorization: Bearer YOUR_TOKEN" 'http://127.0.0.1:8787/potd'
API_TOKEN=YOUR_TOKEN npm run test:api
```

The smoke test calls the real Planespotters API. Run it from the server to verify that server's network access. Unit tests use local mocks: `node --test scripts/*.test.mjs`.

## Caching and errors

Photo metadata is cached for six hours by default (`CACHE_TTL_SECONDS` in `wrangler.toml`, capped at 24 hours). Empty results are cached for five minutes. Concurrent identical lookups share one upstream request. After an upstream HTTP 429, new upstream calls pause for at least five minutes or for Planespotters' longer `Retry-After` value. The cooldown and caches are local to a Worker instance.

Photo routes return 401 for a missing or invalid token, 400 for unsupported searches, 429 for upstream rate limiting, and 502 for other upstream failures. They never return a JetPhotos result or silently fall back to scraping another site.

## Planespotters usage

Follow the [Photo API terms](https://www.planespotters.net/photo/api#terms): visible photographer credit, a link to the original page, unchanged URLs, direct image loading by the viewer, metadata caching for no more than 24 hours, and use only for your own apps or scripts. Do not offer this service as a public photo API or store/re-host its image files. Planespotters currently says its Photo API is unavailable to new users; existing users may continue under those terms.

## License

The code is MIT licensed. Photos remain the property of their photographers.
