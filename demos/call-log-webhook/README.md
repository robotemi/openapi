# call-log-webhook

Local Partner demo for **call log OpenAPI** plus thin webhooks.

The page talks to temi OpenAPI with your Organization Access Token (OAT). A
small Node process on **port 8081** receives `call.log.transcription.ready` /
`call.log.analysis.ready`, verifies `X-Temi-Signature`, and streams events to
the browser over SSE. Put **ngrok** (or another HTTPS tunnel on port 443) in
front so Temi can reach the receiver.

Call-log routes live on the API today (`read:call:log`). They are intentionally
omitted from the public partner docs preview until that surface is published;
this demo uses the live paths.

## What it exercises

| Step | API / local |
|---|---|
| Verify token | `GET /verify` |
| Register webhook | `POST /webhooks` with both `call.log.*` events (`manage:org:webhooks` + `read:call:log`; webhook scope is optional if you only poll) |
| Receive event | `POST /webhook` on this demo (via ngrok) |
| List / detail | `GET /call-logs?channelId=` or `?serialNumber=&from=&to=` |
| Transcript | `GET /call-logs/{id}/transcript` |

Webhook payloads are thin (ids + status / analysis summary). Full transcript
text is only on the GET transcript endpoint.

## Run locally

Node 20+. From this directory:

```bash
npm start
# or: npm run dev
```

Open http://localhost:8081/

Tunnel:

```bash
ngrok http 8081
```

Then in the page:

1. Choose **integration** (or the production host for the org’s region).
2. Paste an OAT with `read:call:log` → **Verify**. Add `manage:org:webhooks` only if you will register a webhook.
3. (Optional) Paste your ngrok URL as **Public webhook URL** (`https://<host>.ngrok-free.app/webhook`) → **Register webhook**.
4. If you registered: keep the one-time signing secret (saved to the local receiver).
5. Complete a recorded call (org with meeting transcription). With webhooks, the live feed shows the event; otherwise list/get by `channelId` or SN + time window, then **GET transcript**.

**Simulate** buttons only exercise the local feed / signature path. They do not
call temi.

## Token safety

- OAT: browser memory only; sent as `x-api-key` to the selected OpenAPI host
  (`api.robotemi.com`, `api.robotemi.cn`, or `integration.dev.temi.cloud`).
- Webhook signing secret: stored in the **local** Node process for verification.
- Do not commit tokens, secrets, or `.env` files.
- This folder has `vercel.json` so GitHub Pages assemble **skips** it (webhook
  receiver is not a static Pages app).

## Notes

- Temi webhook URL rules: `https`, port **443** or **8443** only.
- Max 5 webhooks per token. Delete unused ones from the page.
- Delivery retries on non-2xx / timeout; respond with 2xx within 10 seconds.
- Free ngrok browser interstitial does not apply to Temi’s server-side POST.
