# Release

How to publish the Temi Partner API docs site (Redoc on Cloudflare Pages).

## Source of truth

| Artifact | Source |
|----------|--------|
| API contract / Redoc content | `temi-partner.openapi.yaml` |
| Static docs site | Built from this repository and hosted on Cloudflare Pages project `openapi-docs` |
| Postman Collection / scripts | Derived from the YAML by `.github/workflows/sync-postman.yml` (not the formal contract) |

When changing the API or docs, **edit `temi-partner.openapi.yaml` first**, then publish the docs site. Postman sync runs automatically on `master` when the YAML changes.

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

## Postman (automated on `master`)

OpenAPI is the contract source. GitHub Action **Sync Postman collection** regenerates the Public Collection in place so the **Run in Postman** button (same collection UID) stays valid.

| GitHub | Value |
|--------|--------|
| Secret `POSTMAN_API_KEY` | API key from an account that can **edit** the Public Collection (Editor on that workspace). A valid Run in Postman link can still 404 for a key whose owner is not in the workspace — Postman returns 404 instead of 403 when the resource is invisible to the key. |
| Variable `POSTMAN_COLLECTION_UID` | `29112374-f8ed7d12-56f5-4b55-ab32-df54f7770464` (must match YAML Run in Postman; public workspace `robotemi2020/temi-openapi`) |
| Variable `POSTMAN_WORKSPACE_ID` | `266fefc3-122e-4a2d-9285-1605d419570e` |
| Variables `POSTMAN_ENV_PRODUCTION_UID` / `POSTMAN_ENV_PRODUCTION_CN_UID` / `POSTMAN_ENV_INTEGRATION_UID` | Optional; example Production from share link: `29112374-ba174112-6538-487d-8b3e-f2d1d6544384`. If omitted, the script matches env **names** `Production`, `Production-CN`, `Integration` |

Local:

```bash
npm ci
npm run sync-postman:dry-run          # convert + validate only
# with secrets in the environment:
npm run sync-postman                  # PUT collection (+ sync envs)
npm run sync-postman -- --create-envs # also create missing envs in the workspace
# if the configured UID 404s (deleted Public Collection):
npm run sync-postman -- --create-collection --create-envs
```

If `--create-collection` runs, copy the printed UID into `POSTMAN_COLLECTION_UID` and into the Run in Postman markdown link in `temi-partner.openapi.yaml`, and keep that collection Public.

Rules:

- Do not edit paths/schemas in the Postman UI; change the YAML and let CI overwrite the collection.
- Changing the Public Collection UID requires updating both the GitHub variable and the YAML button in the same change.
- Postman-only scripts/tests do not belong on this Public Collection unless you accept that the next sync may remove them.

## Rollback

In the Cloudflare Pages project, open a previous production deployment and roll it back.

Or restore a known-good file state locally and run `npx wrangler pages deploy public --project-name openapi-docs --branch master` again.
