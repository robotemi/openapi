#!/usr/bin/env node
/**
 * Local Partner OpenAPI call-log demo.
 * Serves the UI and receives temi webhooks on the same port (default 8081).
 * Put ngrok in front: https://….ngrok-free.app → http://localhost:8081
 */
import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = path.join(__dirname, 'static')
const PORT = Number(process.env.PORT || 8081)
const HOST = process.env.HOST || '0.0.0.0'
const MAX_EVENTS = 200
const SIGNATURE_SKEW_SEC = 5 * 60

/** @type {string | null} */
let webhookSecret = null
/** @type {Array<Record<string, unknown>>} */
const events = []
/** @type {Set<http.ServerResponse>} */
const sseClients = new Set()

function sendJson(res, status, body) {
  const raw = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(raw)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function parseSignatureHeader(header) {
  if (!header || typeof header !== 'string') return null
  let t = null
  let v1 = null
  for (const part of header.split(',')) {
    const [k, v] = part.trim().split('=')
    if (k === 't') t = v
    if (k === 'v1') v1 = v
  }
  if (!t || !v1) return null
  const timestamp = Number(t)
  if (!Number.isFinite(timestamp)) return null
  return { timestamp, v1: v1.toLowerCase() }
}

function timingSafeEqualHex(a, b) {
  try {
    const ba = Buffer.from(a, 'hex')
    const bb = Buffer.from(b, 'hex')
    if (ba.length === 0 || ba.length !== bb.length) return false
    return crypto.timingSafeEqual(ba, bb)
  } catch {
    return false
  }
}

function verifyTemiSignature(secret, rawBody, header) {
  const parsed = parseSignatureHeader(header)
  if (!parsed) {
    return { ok: false, reason: 'missing or malformed X-Temi-Signature' }
  }
  const now = Math.floor(Date.now() / 1000)
  if (Math.abs(now - parsed.timestamp) > SIGNATURE_SKEW_SEC) {
    return { ok: false, reason: 'signature timestamp outside 5 minute window' }
  }
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${parsed.timestamp}.${rawBody}`)
    .digest('hex')
  if (!timingSafeEqualHex(expected, parsed.v1)) {
    return { ok: false, reason: 'signature mismatch' }
  }
  return { ok: true, timestamp: parsed.timestamp }
}

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.html') return 'text/html; charset=utf-8'
  if (ext === '.js') return 'text/javascript; charset=utf-8'
  if (ext === '.css') return 'text/css; charset=utf-8'
  if (ext === '.svg') return 'image/svg+xml'
  if (ext === '.ico') return 'image/x-icon'
  return 'application/octet-stream'
}

function serveStatic(req, res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath
  rel = decodeURIComponent(rel.split('?')[0])
  if (rel.includes('..')) {
    res.writeHead(400).end('bad path')
    return
  }
  const filePath = path.join(PUBLIC_DIR, rel)
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(400).end('bad path')
    return
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404).end('not found')
      return
    }
    res.writeHead(200, { 'Content-Type': contentTypeFor(filePath) })
    res.end(data)
  })
}

function pushEvent(entry) {
  events.unshift(entry)
  if (events.length > MAX_EVENTS) events.length = MAX_EVENTS
  const payload = `data: ${JSON.stringify(entry)}\n\n`
  for (const client of sseClients) {
    client.write(payload)
  }
}

function attachSse(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  })
  res.write(`data: ${JSON.stringify({ type: 'demo.connected', at: new Date().toISOString() })}\n\n`)
  sseClients.add(res)
  const heartbeat = setInterval(() => {
    res.write(': ping\n\n')
  }, 25000)
  res.on('close', () => {
    clearInterval(heartbeat)
    sseClients.delete(res)
  })
}

async function handleWebhook(req, res) {
  const rawBuf = await readBody(req)
  const rawBody = rawBuf.toString('utf8')
  const signature = req.headers['x-temi-signature']
  const eventTypeHeader = req.headers['x-temi-event']

  let verification = { ok: false, reason: 'no secret configured yet' }
  if (webhookSecret) {
    verification = verifyTemiSignature(webhookSecret, rawBody, signature)
  }

  let body = null
  try {
    body = rawBody ? JSON.parse(rawBody) : null
  } catch {
    body = { parseError: true, raw: rawBody.slice(0, 2000) }
  }

  const entry = {
    id: crypto.randomUUID(),
    receivedAt: new Date().toISOString(),
    verified: verification.ok,
    verifyReason: verification.ok ? undefined : verification.reason,
    eventTypeHeader: eventTypeHeader || null,
    signaturePresent: Boolean(signature),
    body,
  }
  pushEvent(entry)

  // Acknowledge quickly. Temi retries on non-2xx / timeout.
  if (!webhookSecret) {
    // Still 200 so delivery tests are not stuck; UI marks unverified.
    sendJson(res, 200, { ok: true, verified: false, warning: 'secret not set' })
    return
  }
  if (!verification.ok) {
    sendJson(res, 401, { ok: false, error: verification.reason })
    return
  }
  sendJson(res, 200, { ok: true, verified: true })
}

const server = http.createServer(async (req, res) => {
  const method = req.method || 'GET'
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)

  try {
    if (method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        port: PORT,
        secretConfigured: Boolean(webhookSecret),
        eventCount: events.length,
        sseClients: sseClients.size,
      })
      return
    }

    if (method === 'GET' && url.pathname === '/api/events') {
      sendJson(res, 200, { events, secretConfigured: Boolean(webhookSecret) })
      return
    }

    if (method === 'GET' && url.pathname === '/api/stream') {
      attachSse(res)
      return
    }

    if (method === 'POST' && url.pathname === '/api/secret') {
      const raw = await readBody(req)
      let parsed
      try {
        parsed = JSON.parse(raw.toString('utf8') || '{}')
      } catch {
        sendJson(res, 400, { error: 'invalid JSON' })
        return
      }
      const secret = typeof parsed.secret === 'string' ? parsed.secret.trim() : ''
      if (!secret) {
        webhookSecret = null
        sendJson(res, 200, { ok: true, secretConfigured: false })
        return
      }
      webhookSecret = secret
      sendJson(res, 200, { ok: true, secretConfigured: true, secretPrefix: secret.slice(0, 6) })
      return
    }

    if (method === 'POST' && url.pathname === '/api/clear-events') {
      events.length = 0
      sendJson(res, 200, { ok: true })
      return
    }

    if (method === 'POST' && url.pathname === '/api/simulate') {
      const raw = await readBody(req)
      let parsed = {}
      try {
        parsed = JSON.parse(raw.toString('utf8') || '{}')
      } catch {
        sendJson(res, 400, { error: 'invalid JSON' })
        return
      }
      const type = parsed.type === 'call.log.analysis.ready'
        ? 'call.log.analysis.ready'
        : 'call.log.transcription.ready'
      const callLogId = typeof parsed.callLogId === 'string' && parsed.callLogId
        ? parsed.callLogId
        : '000000000000000000000001'
      const channelId = typeof parsed.channelId === 'string' && parsed.channelId
        ? parsed.channelId
        : 'sim-channel'
      const body = type === 'call.log.analysis.ready'
        ? {
            eventId: `wh_call_an_${callLogId}_sim`,
            type,
            occurredAt: new Date().toISOString(),
            organizationId: 'sim-org',
            robotId: 'sim-robot',
            channelId,
            callLogId,
            analyses: { doctor_visit: { status: 'completed', isDoctorVisit: true, count: 1 } },
          }
        : {
            eventId: `wh_call_tx_${callLogId}_ready`,
            type,
            occurredAt: new Date().toISOString(),
            organizationId: 'sim-org',
            robotId: 'sim-robot',
            channelId,
            callLogId,
            status: 'ready',
          }
      const rawBody = JSON.stringify(body)
      const timestamp = Math.floor(Date.now() / 1000)
      const headers = {
        'x-temi-event': type,
        'content-type': 'application/json',
      }
      if (webhookSecret) {
        const digest = crypto
          .createHmac('sha256', webhookSecret)
          .update(`${timestamp}.${rawBody}`)
          .digest('hex')
        headers['x-temi-signature'] = `t=${timestamp},v1=${digest}`
      }
      // Reuse webhook handler path via synthetic request shape
      const entry = {
        id: crypto.randomUUID(),
        receivedAt: new Date().toISOString(),
        verified: Boolean(webhookSecret),
        verifyReason: webhookSecret ? undefined : 'simulated without secret',
        eventTypeHeader: type,
        signaturePresent: Boolean(headers['x-temi-signature']),
        simulated: true,
        body,
      }
      pushEvent(entry)
      sendJson(res, 200, { ok: true, entry })
      return
    }

    if (
      (method === 'POST' || method === 'PUT')
      && (url.pathname === '/webhook' || url.pathname === '/temi/webhook')
    ) {
      await handleWebhook(req, res)
      return
    }

    if (method === 'GET' || method === 'HEAD') {
      serveStatic(req, res, url.pathname)
      return
    }

    sendJson(res, 404, { error: 'not found' })
  } catch (error) {
    console.error(error)
    sendJson(res, 500, { error: 'internal error' })
  }
})

server.listen(PORT, HOST, () => {
  console.log(`call-log webhook demo listening on http://${HOST}:${PORT}`)
  console.log(`Webhook path: POST /webhook  (also /temi/webhook)`)
  console.log(`Point ngrok at this port, then register:`)
  console.log(`  https://<your-ngrok-host>/webhook`)
})
