# Release

How to publish the Temi Partner API docs site (Redoc on Cloudflare Pages).

## Source of truth

| Artifact | Source |
|----------|--------|
| API contract / Redoc content | `temi-partner.openapi.yaml` |
| Static docs site | Built from this repository and hosted on Cloudflare Pages project `openapi-docs` |
| Postman Collection / scripts | Postman (derived from the YAML; not the formal contract) |

When changing the API or docs, **edit `temi-partner.openapi.yaml` first**, then publish the docs site. Sync Postman afterward if needed.

## URLs

| Environment | URL |
|-------------|-----|
| Production (custom domain) | https://openapi-docs.robotemi.com |
| Production (Pages default) | https://openapi-docs-4wn.pages.dev |

The Pages project is connected to this GitHub repository on the Cloudflare account `temi`. Production branch is `master`.

## Prerequisites

- Node.js 24 (for local preview / manual builds)
- Cloudflare Pages project linked to `robotemi/openapi` with Build configuration:
  - Framework preset: None
  - Build command: `npm run build`
  - Build output directory: `public`
  - Production branch: `master`

## Local preview

```bash
npm install
npm run dev          # live Redoc preview of the YAML
# or
npm run build && npm run preview   # preview the same static output as production
```

## Production release

Git (normal path): merge or push to `master`. Cloudflare Builds runs `npm run build` and publishes `public/` to the Pages project. That deployment aliases https://openapi-docs.robotemi.com.

Demo-only commits stay on the GitHub Pages workflow (`.github/workflows/pages-demos.yml`).

CLI fallback (when you need an out-of-band upload):

```bash
npm ci
npm run build
npx wrangler pages deploy public --project-name openapi-docs --branch master
```

After deploy, open https://openapi-docs.robotemi.com and verify:

- [ ] Title and `info.version` are correct
- [ ] Changed paths / schemas / descriptions appear
- [ ] Logo, favicon, and Run in Postman button work
- [ ] Custom domain HTTPS is OK
- [ ] https://openapi-docs.robotemi.com/temi-partner.openapi.yaml serves YAML (`Content-Type: application/yaml`), not the Redoc HTML

The published spec URL is suitable for tools that import OpenAPI from a URL (for example Hoppscotch:
`https://hoppscotch.io/import?type=openapi&url=https://openapi-docs.robotemi.com/temi-partner.openapi.yaml`).
Hoppscotch maps only `servers[0]` into a collection `baseUrl`; it does not create one Environment per server.

## Postman (optional, after publish)

OpenAPI is the contract source. Postman may hold tests, pre/post scripts, and other items YAML cannot express.

1. Re-import / update the Public Collection from the latest `temi-partner.openapi.yaml`
2. Confirm the **Run in Postman** button still targets that Public Collection (in YAML `info.description`)
3. Maintain environments (e.g. `baseUrl`, Production) in Postman

Do not treat Postman-only field edits as formal API changes; write those back to the YAML first.

## Rollback

In the Cloudflare Pages project, open a previous production deployment and roll it back.

Or restore a known-good file state locally and run `npx wrangler pages deploy public --project-name openapi-docs --branch master` again.
