# QNL integration demonstration: middle-tier search

Tender-stage demonstration for QNL-RFQ-90 (Addendum 01, item 4): a read-only, server-side
middle tier that calls public library search APIs, maps their responses to one canonical record
and shows failure handling. It is not connected to any QNL system.

Live: https://qnl-integration-demo.vercel.app · Documentation and demo API key: `/docs.html` ·
OpenAPI 3.0.3: `/openapi.json`

This demo runs on Vercel. The production target is a containerised middle tier on Azure
Kubernetes Service behind Azure API Management, on QNL's Azure subscription in Qatar Central.

## Layout

| Path | What it is |
|---|---|
| `api/v1/search.js` | `GET /api/v1/search`: needs `X-API-Key`, rate limited per key |
| `api/v1/health.js` | `GET /api/v1/health`: status and version; details with a key |
| `api/demo/search.js` | Server route used by the homepage; adds the site key on the server |
| `lib/middletier.js` | Provider adapters, mapping, retries, circuit breaker, 9 s time budget, timing |
| `lib/gateway.js` | API-key check, per-key and per-visitor rate limits, JSON error bodies |
| `public/` | The only folder served as static files: homepage, docs, OpenAPI spec |
| `vercel.json` | Serves `public/` only; `no-store` on API responses; security headers |

## Environment variables (set in Vercel, never committed)

| Name | Purpose |
|---|---|
| `QNL_DEMO_API_KEY` | Public demo key for evaluators (printed on `docs.html`); 30 requests a minute |
| `QNL_SITE_API_KEY` | Key used only by `/api/demo/search`; never sent to the browser |
| `GOOGLE_BOOKS_API_KEY` | Optional; sent only server-side to Google Books |

## Deploying

The Vercel project `qnl-integration-demo` is linked to this repository: a push to `main`
deploys to production. There is no build step.

## History

The first commit is the source recovered from the earlier CLI deployment
(`dpl_GWVKGg5jcHtW6macYXATRb3M6beP`); every file matched the SHA-1 Vercel held for it.
