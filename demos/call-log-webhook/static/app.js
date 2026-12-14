const ENVIRONMENTS = {
    production: 'https://api.robotemi.com/openapi/v1',
    'production-cn': 'https://api.robotemi.cn/openapi/v1',
    integration: 'https://integration.dev.temi.cloud/openapi/v1',
}

const CALL_LOG_EVENTS = [
    'call.log.transcription.ready',
    'call.log.analysis.ready',
]

const el = {
    env: document.getElementById('env'),
    token: document.getElementById('token'),
    verify: document.getElementById('verify'),
    clearToken: document.getElementById('clear-token'),
    verifyStatus: document.getElementById('verify-status'),
    verifyOut: document.getElementById('verify-out'),
    publicUrl: document.getElementById('public-url'),
    webhookDesc: document.getElementById('webhook-desc'),
    registerWebhook: document.getElementById('register-webhook'),
    listWebhooks: document.getElementById('list-webhooks'),
    deleteWebhook: document.getElementById('delete-webhook'),
    webhookStatus: document.getElementById('webhook-status'),
    webhookOut: document.getElementById('webhook-out'),
    secret: document.getElementById('secret'),
    saveSecret: document.getElementById('save-secret'),
    secretState: document.getElementById('secret-state'),
    sseState: document.getElementById('sse-state'),
    clearEvents: document.getElementById('clear-events'),
    simulateTx: document.getElementById('simulate-tx'),
    simulateAn: document.getElementById('simulate-an'),
    eventFeed: document.getElementById('event-feed'),
    channelId: document.getElementById('channel-id'),
    callLogId: document.getElementById('call-log-id'),
    serial: document.getElementById('serial'),
    from: document.getElementById('from'),
    to: document.getElementById('to'),
    listLogs: document.getElementById('list-logs'),
    getLog: document.getElementById('get-log'),
    getTranscript: document.getElementById('get-transcript'),
    fetchStatus: document.getElementById('fetch-status'),
    fetchOut: document.getElementById('fetch-out'),
}

/** @type {string | null} */
let oat = null
/** @type {string | null} */
let selectedWebhookId = null
/** @type {string[]} */
let tokenScopes = []

function baseUrl() {
    return ENVIRONMENTS[el.env.value] || ENVIRONMENTS.integration
}

function setStatus(node, text, kind = '') {
    if (!text) {
        node.hidden = true
        node.textContent = ''
        node.className = 'status'
        return
    }
    node.hidden = false
    node.textContent = text
    node.className = `status ${kind}`.trim()
}

function showJson(node, value) {
    node.hidden = false
    node.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

function hasScope(required) {
    return tokenScopes.includes(required)
}

async function partnerFetch(path, { method = 'GET', body } = {}) {
    if (!oat) {
        throw new Error('Paste an OAT and click Verify first')
    }
    const headers = {
        'x-api-key': oat,
        Accept: 'application/json',
    }
    let payload
    if (body !== undefined) {
        headers['Content-Type'] = 'application/json'
        payload = JSON.stringify(body)
    }
    const res = await fetch(`${baseUrl()}${path}`, {
        method,
        headers,
        body: payload,
        redirect: 'error',
    })
    const text = await res.text()
    let json = null
    if (text) {
        try {
            json = JSON.parse(text)
        } catch {
            json = text
        }
    }
    if (!res.ok) {
        const err = new Error(
            typeof json === 'object' && json && json.error
                ? json.error
                : `HTTP ${res.status}`,
        )
        err.status = res.status
        err.body = json
        throw err
    }
    return json
}

async function localFetch(path, { method = 'GET', body } = {}) {
    const headers = { Accept: 'application/json' }
    let payload
    if (body !== undefined) {
        headers['Content-Type'] = 'application/json'
        payload = JSON.stringify(body)
    }
    const res = await fetch(path, { method, headers, body: payload })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) {
        throw new Error(json.error || `local HTTP ${res.status}`)
    }
    return json
}

function syncSecretPill(configured, prefix) {
    if (!configured) {
        el.secretState.textContent = 'secret: none'
        el.secretState.className = 'pill'
        return
    }
    el.secretState.textContent = `secret: ${prefix || 'set'}…`
    el.secretState.className = 'pill ok'
}

function fillIdsFromEvent(body) {
    if (!body || typeof body !== 'object') return
    if (typeof body.channelId === 'string' && body.channelId) {
        el.channelId.value = body.channelId
    }
    if (typeof body.callLogId === 'string' && body.callLogId) {
        el.callLogId.value = body.callLogId
    }
}

function renderEvent(entry) {
    const card = document.createElement('article')
    card.className = 'card'

    const header = document.createElement('header')
    const type = entry?.body?.type || entry?.eventTypeHeader || 'unknown'
    const typeEl = document.createElement('strong')
    typeEl.textContent = type
    header.appendChild(typeEl)

    const verified = document.createElement('span')
    verified.className = `pill ${entry.verified ? 'ok' : 'bad'}`
    verified.textContent = entry.verified ? 'signature ok' : `unverified${entry.verifyReason ? `: ${entry.verifyReason}` : ''}`
    header.appendChild(verified)

    if (entry.simulated) {
        const sim = document.createElement('span')
        sim.className = 'pill'
        sim.textContent = 'simulated'
        header.appendChild(sim)
    }

    const meta = document.createElement('div')
    meta.className = 'meta'
    meta.textContent = entry.receivedAt || ''
    header.appendChild(meta)
    card.appendChild(header)

    const pre = document.createElement('pre')
    pre.textContent = JSON.stringify(entry.body, null, 2)
    card.appendChild(pre)

    if (entry?.body?.callLogId) {
        const actions = document.createElement('div')
        actions.className = 'actions'
        const use = document.createElement('button')
        use.type = 'button'
        use.className = 'secondary'
        use.textContent = 'Use ids'
        use.addEventListener('click', () => fillIdsFromEvent(entry.body))
        actions.appendChild(use)

        if (entry.body.type === 'call.log.transcription.ready' || entry.body.type === 'call.log.analysis.ready') {
            const pull = document.createElement('button')
            pull.type = 'button'
            pull.textContent = entry.body.type === 'call.log.transcription.ready'
                ? 'GET transcript'
                : 'GET call log'
            pull.addEventListener('click', async () => {
                fillIdsFromEvent(entry.body)
                if (entry.body.type === 'call.log.transcription.ready') {
                    await onGetTranscript()
                } else {
                    await onGetLog()
                }
            })
            actions.appendChild(pull)
        }
        card.appendChild(actions)
    }

    el.eventFeed.prepend(card)
}

async function refreshSecretState() {
    const state = await localFetch('/api/events')
    syncSecretPill(state.secretConfigured)
}

async function onVerify() {
    oat = el.token.value.trim() || null
    tokenScopes = []
    selectedWebhookId = null
    setStatus(el.verifyStatus, 'Verifying…')
    el.verifyOut.hidden = true
    try {
        const data = await partnerFetch('/verify')
        tokenScopes = Array.isArray(data.scopes) ? data.scopes : []
        if (!hasScope('read:call:log')) {
            setStatus(
                el.verifyStatus,
                'Token verified, but missing required scope: read:call:log',
                'warn',
            )
        } else if (!hasScope('manage:org:webhooks')) {
            setStatus(
                el.verifyStatus,
                'Token verified — call-log reads OK; manage:org:webhooks optional (needed only to register webhooks)',
                'ok',
            )
        } else {
            setStatus(el.verifyStatus, 'Token verified — call log + webhook scopes present', 'ok')
        }
        showJson(el.verifyOut, data)
    } catch (error) {
        oat = null
        setStatus(el.verifyStatus, error.message || String(error), 'bad')
        if (error.body) showJson(el.verifyOut, error.body)
    }
}

async function onRegisterWebhook() {
    setStatus(el.webhookStatus, 'Registering…')
    el.webhookOut.hidden = true
    try {
        if (!hasScope('read:call:log')) {
            throw new Error('Need read:call:log on the token')
        }
        if (!hasScope('manage:org:webhooks')) {
            throw new Error('Registering webhooks needs manage:org:webhooks (optional for GET call-logs / transcript)')
        }
        const url = el.publicUrl.value.trim()
        if (!url.startsWith('https://')) {
            throw new Error('Webhook URL must be https://… (ngrok public URL)')
        }
        const created = await partnerFetch('/webhooks', {
            method: 'POST',
            body: {
                url,
                events: CALL_LOG_EVENTS,
                description: el.webhookDesc.value.trim() || undefined,
            },
        })
        selectedWebhookId = created.webhookId || null
        if (created.secret) {
            el.secret.value = created.secret
            await localFetch('/api/secret', { method: 'POST', body: { secret: created.secret } })
            syncSecretPill(true, created.secretPrefix || created.secret.slice(0, 6))
        }
        setStatus(
            el.webhookStatus,
            `Registered ${created.webhookId}. Signing secret saved to the local receiver (shown once).`,
            'ok',
        )
        showJson(el.webhookOut, created)
    } catch (error) {
        setStatus(el.webhookStatus, error.message || String(error), 'bad')
        if (error.body) showJson(el.webhookOut, error.body)
    }
}

async function onListWebhooks() {
    setStatus(el.webhookStatus, 'Listing…')
    try {
        const data = await partnerFetch('/webhooks')
        const hooks = Array.isArray(data.webhooks) ? data.webhooks : []
        if (hooks[0]?.webhookId) selectedWebhookId = hooks[0].webhookId
        setStatus(el.webhookStatus, `${hooks.length} webhook(s). Selected: ${selectedWebhookId || 'none'}`, 'ok')
        showJson(el.webhookOut, data)
    } catch (error) {
        setStatus(el.webhookStatus, error.message || String(error), 'bad')
        if (error.body) showJson(el.webhookOut, error.body)
    }
}

async function onDeleteWebhook() {
    if (!selectedWebhookId) {
        setStatus(el.webhookStatus, 'List webhooks first (or register one) so a webhookId is selected', 'warn')
        return
    }
    setStatus(el.webhookStatus, `Deleting ${selectedWebhookId}…`)
    try {
        await partnerFetch(`/webhooks/${encodeURIComponent(selectedWebhookId)}`, { method: 'DELETE' })
        setStatus(el.webhookStatus, `Deleted ${selectedWebhookId}`, 'ok')
        selectedWebhookId = null
        showJson(el.webhookOut, { deleted: true })
    } catch (error) {
        setStatus(el.webhookStatus, error.message || String(error), 'bad')
        if (error.body) showJson(el.webhookOut, error.body)
    }
}

async function onSaveSecret() {
    const secret = el.secret.value.trim()
    try {
        const result = await localFetch('/api/secret', {
            method: 'POST',
            body: { secret },
        })
        syncSecretPill(result.secretConfigured, result.secretPrefix)
        setStatus(el.webhookStatus, result.secretConfigured ? 'Secret saved on local receiver' : 'Secret cleared', 'ok')
    } catch (error) {
        setStatus(el.webhookStatus, error.message || String(error), 'bad')
    }
}

async function onListLogs() {
    setStatus(el.fetchStatus, 'Listing…')
    el.fetchOut.hidden = true
    try {
        const params = new URLSearchParams()
        const channelId = el.channelId.value.trim()
        const serial = el.serial.value.trim()
        if (channelId) params.set('channelId', channelId)
        if (serial) params.set('serialNumber', serial)
        if (el.from.value.trim()) params.set('from', el.from.value.trim())
        if (el.to.value.trim()) params.set('to', el.to.value.trim())
        params.set('limit', '20')
        const data = await partnerFetch(`/call-logs?${params.toString()}`)
        const first = data?.logs?.[0]
        if (first?.id) el.callLogId.value = first.id
        if (first?.channelId) el.channelId.value = first.channelId
        if (first?.serialNumber) el.serial.value = first.serialNumber
        setStatus(el.fetchStatus, `${data?.logs?.length ?? 0} log(s)`, 'ok')
        showJson(el.fetchOut, data)
    } catch (error) {
        setStatus(el.fetchStatus, error.message || String(error), 'bad')
        if (error.body) showJson(el.fetchOut, error.body)
    }
}

async function onGetLog() {
    setStatus(el.fetchStatus, 'GET call log…')
    el.fetchOut.hidden = true
    try {
        const id = el.callLogId.value.trim()
        if (!id) throw new Error('callLogId required')
        const data = await partnerFetch(`/call-logs/${encodeURIComponent(id)}`)
        if (data.channelId) el.channelId.value = data.channelId
        if (data.serialNumber) el.serial.value = data.serialNumber
        setStatus(el.fetchStatus, `call log ${id}`, 'ok')
        showJson(el.fetchOut, data)
    } catch (error) {
        setStatus(el.fetchStatus, error.message || String(error), 'bad')
        if (error.body) showJson(el.fetchOut, error.body)
    }
}

async function onGetTranscript() {
    setStatus(el.fetchStatus, 'GET transcript…')
    el.fetchOut.hidden = true
    try {
        const id = el.callLogId.value.trim()
        if (!id) throw new Error('callLogId required')
        const data = await partnerFetch(`/call-logs/${encodeURIComponent(id)}/transcript`)
        setStatus(el.fetchStatus, `transcript status: ${data.status}`, data.status === 'ready' ? 'ok' : 'warn')
        showJson(el.fetchOut, data)
    } catch (error) {
        setStatus(el.fetchStatus, error.message || String(error), 'bad')
        if (error.body) showJson(el.fetchOut, error.body)
    }
}

function connectSse() {
    const source = new EventSource('/api/stream')
    source.onopen = () => {
        el.sseState.textContent = 'sse: live'
        el.sseState.className = 'pill ok'
    }
    source.onerror = () => {
        el.sseState.textContent = 'sse: reconnecting'
        el.sseState.className = 'pill bad'
    }
    source.onmessage = (message) => {
        try {
            const entry = JSON.parse(message.data)
            if (entry.type === 'demo.connected') return
            renderEvent(entry)
            if (entry?.body?.type?.startsWith('call.log.')) {
                fillIdsFromEvent(entry.body)
            }
        } catch {
            // ignore malformed
        }
    }
}

el.verify.addEventListener('click', onVerify)
el.clearToken.addEventListener('click', () => {
    oat = null
    tokenScopes = []
    el.token.value = ''
    setStatus(el.verifyStatus, 'Token cleared', 'ok')
    el.verifyOut.hidden = true
})
el.env.addEventListener('change', () => {
    oat = null
    tokenScopes = []
    setStatus(el.verifyStatus, 'Environment changed — verify again', 'warn')
})
el.registerWebhook.addEventListener('click', onRegisterWebhook)
el.listWebhooks.addEventListener('click', onListWebhooks)
el.deleteWebhook.addEventListener('click', onDeleteWebhook)
el.saveSecret.addEventListener('click', onSaveSecret)
el.clearEvents.addEventListener('click', async () => {
    await localFetch('/api/clear-events', { method: 'POST', body: {} })
    el.eventFeed.innerHTML = ''
})
el.simulateTx.addEventListener('click', async () => {
    await localFetch('/api/simulate', {
        method: 'POST',
        body: {
            type: 'call.log.transcription.ready',
            callLogId: el.callLogId.value.trim() || undefined,
            channelId: el.channelId.value.trim() || undefined,
        },
    })
})
el.simulateAn.addEventListener('click', async () => {
    await localFetch('/api/simulate', {
        method: 'POST',
        body: {
            type: 'call.log.analysis.ready',
            callLogId: el.callLogId.value.trim() || undefined,
            channelId: el.channelId.value.trim() || undefined,
        },
    })
})
el.listLogs.addEventListener('click', onListLogs)
el.getLog.addEventListener('click', onGetLog)
el.getTranscript.addEventListener('click', onGetTranscript)

connectSse()
refreshSecretState().catch(() => {})

// Default from/to: last 7 days
const now = new Date()
const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
if (!el.to.value) el.to.value = now.toISOString()
if (!el.from.value) el.from.value = weekAgo.toISOString()
