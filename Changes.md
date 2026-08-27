# Caching Reliability Fixes

## Summary

This change repairs the SideHustle API's in-memory cache so that it improves read performance without becoming a second, inconsistent source of truth. The implementation now stores only resolved, valid database results, expires entries automatically, scopes keys by resource, and invalidates affected entries after writes.

## Issues identified

| Area | Original behavior | Impact |
| --- | --- | --- |
| List cache key | Every list response used `global_data_key`. | A single generic key made the cache difficult to reason about and unsafe to extend with additional resource types or query variants. |
| Promise handling | The list query's Promise was written to the cache before it resolved. | Cache consumers could receive a Promise-shaped value instead of task data. |
| Stale data | POST and DELETE never invalidated the list cache; DELETE also left the detail entry in memory. | New tasks could be missing and deleted tasks could remain visible. |
| Missing-task responses | `null` detail results were cached indefinitely and returned with HTTP 200. | One missing record could poison future reads and clients could not distinguish “not found” from success. |
| Memory growth | The raw `Map` had no expiration or cleanup. | Entries accumulated for the life of the process. |
| Error handling | Route catch blocks logged errors but did not call `next` or send a response. | Requests could hang until the client timed out. |
| Input and status contracts | POST accepted invalid values and returned 200; DELETE returned a JSON body with 200. | Database errors leaked through unclear API behavior and clients could not rely on HTTP semantics. |
| Configuration | CORS and port values were hardcoded, with no environment template. | Deployment configuration was less portable and local secrets had no safe template. |

## Improvements implemented

### 1. Dedicated TTL cache service

`backend/src/services/cache.service.js` contains a small `TTLCache` class with expiration-on-read, periodic expired-entry cleanup, explicit deletion, and disposal for graceful shutdown. `set` rejects `null` and `undefined`, which prevents invalid database responses from entering the cache.

The service also owns the cache key contract:

```text
tasks:list
task:<id>
```

This namespacing prevents list and detail responses from colliding and gives future query-specific keys a predictable extension point.

### 2. Correct cache lifecycle

The API awaits database reads before caching them. GET requests return cached values only when `get` returns a non-expired value. POST invalidates `tasks:list`, while PUT/PATCH and DELETE invalidate both `tasks:list` and `task:<id>`. An update repopulates its detail entry with the freshly persisted record, so the immediate response and the next read agree.

### 3. Predictable API behavior

The API now validates task input before touching Prisma. It returns `201 Created` for POST, `200 OK` for successful GET and update operations, `204 No Content` for DELETE, `400 Bad Request` for malformed input or IDs, and `404 Not Found` for missing tasks and routes. Prisma's `P2025` is translated to a safe 404 response, and unexpected errors become a generic 500 JSON response rather than an indefinitely hanging request or a leaked stack trace.

### 4. Testable application structure

The Express app is now created by `createApp({ prisma, cache })` in `backend/src/app.js`. This keeps the production bootstrap small and makes the HTTP behavior testable with a fake Prisma client. The test suite covers cache hits, namespaced keys, TTL expiration, null protection, create/delete/update invalidation, missing records, validation-before-database behavior, and status codes.

### 5. Environment-safe bootstrap

The server loads `.env`, supports `PORT`, `FRONTEND_ORIGIN`, and `CACHE_TTL_MS`, and includes a `.env.example` template. The Prisma client and cache are disposed during SIGINT/SIGTERM shutdown.

## Verification

Run the following commands from `backend`:

```bash
npm install
npm test
```

The frontend remains compatible with the existing API routes. The API can be run locally with `npm run dev` after configuring `DATABASE_URL` in a local `.env` file.

## References

[1]: https://expressjs.com/en/guide/error-handling.html "Express error handling guide"
[2]: https://www.prisma.io/docs/orm/prisma-client/queries/crud "Prisma CRUD queries"
[3]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Status "MDN HTTP status reference"
