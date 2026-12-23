#!/usr/bin/env node
/**
 * Convert temi-partner.openapi.yaml → Postman Collection v2.1 and PUT it
 * over the fixed Public Collection (same UID → Run in Postman link stays).
 *
 * Optionally sync environments from OpenAPI `servers` (baseUrl only; preserve
 * other keys such as apiKey).
 *
 * Env:
 *   POSTMAN_API_KEY              required unless --dry-run
 *   POSTMAN_COLLECTION_UID       required unless --dry-run or --create-collection
 *   POSTMAN_WORKSPACE_ID         required to create collection/envs; used to list
 *   POSTMAN_ENV_PRODUCTION_UID   optional; match by name if omitted
 *   POSTMAN_ENV_PRODUCTION_CN_UID
 *   POSTMAN_ENV_INTEGRATION_UID
 *
 * Flags:
 *   --dry-run            convert + validate only; write artifact; no Postman writes
 *   --skip-envs          do not create/update environments
 *   --create-envs        create missing envs in POSTMAN_WORKSPACE_ID
 *   --create-collection  POST a new collection in the workspace when UID is
 *                        missing or returns 404 (then print the new UID)
 *   --out <path>         write generated collection JSON (default: tmp under cwd)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const { convert } = require('openapi-to-postmanv2');

const ROOT = path.resolve(__dirname, '..');
const SPEC_PATH = path.join(ROOT, 'temi-partner.openapi.yaml');
const API_BASE = 'https://api.getpostman.com';

const REQUIRED_PATH_SNIPPETS = [
  '/verify',
  '/robots',
  '/sequences/play',
  '/sequence-media',
  '/webhooks',
];

function parseArgs(argv) {
  const args = {
    dryRun: false,
    skipEnvs: false,
    createEnvs: false,
    createCollection: false,
    out: path.join(ROOT, 'tmp-postman-collection.json'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--skip-envs') args.skipEnvs = true;
    else if (a === '--create-envs') args.createEnvs = true;
    else if (a === '--create-collection') args.createCollection = true;
    else if (a === '--out') args.out = path.resolve(argv[++i]);
    else if (a === '--help' || a === '-h') {
      console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(2, 28).join('\n'));
      process.exit(0);
    } else {
      fail(`Unknown argument: ${a}`);
    }
  }
  return args;
}

function fail(message) {
  console.error(`sync-postman: ${message}`);
  process.exit(1);
}

function convertOpenApi(rawYaml) {
  return new Promise((resolve, reject) => {
    convert(
      { type: 'string', data: rawYaml },
      {
        folderStrategy: 'Tags',
        requestParametersResolution: 'Example',
        exampleParametersResolution: 'Example',
        includeAuthInfoInExample: true,
      },
      (err, result) => {
        if (err) return reject(err);
        if (!result || !result.result) {
          return reject(new Error(result?.reason || 'openapi-to-postmanv2 failed'));
        }
        resolve(result.output[0].data);
      },
    );
  });
}

function walkRequests(items, visit) {
  for (const item of items || []) {
    if (Array.isArray(item.item)) walkRequests(item.item, visit);
    else if (item.request) visit(item);
  }
}

function requestPath(request) {
  const url = request.url;
  if (!url) return '';
  if (typeof url === 'string') {
    try {
      return new URL(url.replace(/^\{\{baseUrl\}\}/, 'https://example.invalid')).pathname;
    } catch {
      return url;
    }
  }
  const parts = url.path || [];
  return '/' + parts.map((p) => String(p).replace(/^:/, '')).join('/');
}

function assertCollectionShape(collection) {
  const paths = [];
  walkRequests(collection.item, (item) => {
    paths.push(requestPath(item.request));
  });
  if (paths.length < 5) {
    fail(`Converted collection has too few requests (${paths.length})`);
  }
  for (const snippet of REQUIRED_PATH_SNIPPETS) {
    const needle = snippet.replace(/^\//, '');
    if (!paths.some((p) => p.includes(needle))) {
      fail(`Converted collection missing path containing "${snippet}". Got: ${paths.join(', ')}`);
    }
  }
  const baseUrl = (collection.variable || []).find((v) => v.key === 'baseUrl');
  if (!baseUrl || !baseUrl.value) {
    fail('Converted collection missing collection variable baseUrl');
  }
  console.log(`sync-postman: converted ${paths.length} requests; baseUrl=${baseUrl.value}`);
}

function serversFromSpec(doc) {
  const servers = Array.isArray(doc.servers) ? doc.servers : [];
  if (!servers.length) fail('OpenAPI has no servers[]');
  return servers.map((s) => {
    const description = String(s.description || '').trim();
    const url = String(s.url || '').trim().replace(/\/$/, '');
    if (!url) fail('OpenAPI server entry missing url');
    if (!description) fail(`OpenAPI server ${url} missing description (used as env name)`);
    return { name: description, baseUrl: url };
  });
}

async function postmanRaw(apiKey, method, apiPath, body) {
  const res = await fetch(`${API_BASE}${apiPath}`, {
    method,
    headers: {
      'X-Api-Key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { ok: res.ok, status: res.status, json, text };
}

async function postman(apiKey, method, apiPath, body) {
  const { ok, status, json, text } = await postmanRaw(apiKey, method, apiPath, body);
  if (!ok) {
    fail(`Postman ${method} ${apiPath} → ${status}: ${text.slice(0, 800)}`);
  }
  return json;
}

async function listWorkspaceCollections(apiKey, workspaceId) {
  const q = workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : '';
  const data = await postman(apiKey, 'GET', `/collections${q}`);
  return data.collections || [];
}

function formatCollectionHint(collections) {
  if (!collections.length) return '(none visible to this API key)';
  return collections
    .map((c) => `  - ${c.name}  uid=${c.uid}${c.isPublic ? '  (public)' : ''}`)
    .join('\n');
}

function runInPostmanUrl(uid, workspaceId) {
  const base = `https://app.getpostman.com/run-collection/${uid}`;
  if (!workspaceId) return base;
  const collectionUrl = encodeURIComponent(
    `entityId=${uid}&entityType=collection&workspaceId=${workspaceId}`,
  );
  return `${base}?action=collection%2Ffork&source=rip_markdown&collection-url=${collectionUrl}`;
}

function printNewUidInstructions(uid, workspaceId) {
  console.log('');
  console.log('sync-postman: next steps (collection UID changed):');
  console.log(`  1. Set GitHub Actions variable POSTMAN_COLLECTION_UID=${uid}`);
  console.log('  2. Update the Run in Postman markdown link in temi-partner.openapi.yaml to:');
  console.log(`     ${runInPostmanUrl(uid, workspaceId)}`);
  console.log('  3. Ensure the collection (and workspace) stay Public for the button.');
  console.log('');
}

function envUidMapFromProcess() {
  return {
    Production: process.env.POSTMAN_ENV_PRODUCTION_UID || '',
    'Production-CN': process.env.POSTMAN_ENV_PRODUCTION_CN_UID || '',
    Integration: process.env.POSTMAN_ENV_INTEGRATION_UID || '',
  };
}

function mergeEnvironmentValues(existingValues, baseUrl) {
  const values = Array.isArray(existingValues)
    ? existingValues.map((v) => ({ ...v }))
    : [];
  const upsert = (key, patch) => {
    const i = values.findIndex((v) => v.key === key);
    if (i === -1) values.push({ key, enabled: true, ...patch });
    else values[i] = { ...values[i], ...patch, key, enabled: values[i].enabled !== false };
  };
  upsert('baseUrl', { value: baseUrl, type: 'default' });
  if (!values.some((v) => v.key === 'apiKey')) {
    values.push({ key: 'apiKey', value: '', type: 'secret', enabled: true });
  }
  return values;
}

async function syncEnvironments(apiKey, servers, args) {
  const configured = envUidMapFromProcess();
  const workspaceId = process.env.POSTMAN_WORKSPACE_ID || '';

  let listed = [];
  if (workspaceId) {
    const data = await postman(apiKey, 'GET', `/environments?workspace=${encodeURIComponent(workspaceId)}`);
    listed = data.environments || [];
  } else {
    const data = await postman(apiKey, 'GET', '/environments');
    listed = data.environments || [];
  }

  for (const server of servers) {
    let uid = configured[server.name] || '';
    if (!uid) {
      const hit = listed.find((e) => e.name === server.name);
      uid = hit?.uid || hit?.id || '';
    }

    if (!uid) {
      if (!args.createEnvs) {
        console.warn(
          `sync-postman: skip env "${server.name}" (no UID; set POSTMAN_ENV_* or pass --create-envs with POSTMAN_WORKSPACE_ID)`,
        );
        continue;
      }
      if (!workspaceId) fail('--create-envs requires POSTMAN_WORKSPACE_ID');
      const created = await postman(apiKey, 'POST', `/environments?workspace=${encodeURIComponent(workspaceId)}`, {
        environment: {
          name: server.name,
          values: mergeEnvironmentValues([], server.baseUrl),
        },
      });
      uid = created.environment?.uid;
      console.log(`sync-postman: created env "${server.name}" uid=${uid}`);
      continue;
    }

    const current = await postman(apiKey, 'GET', `/environments/${encodeURIComponent(uid)}`);
    const name = current.environment?.name || server.name;
    const values = mergeEnvironmentValues(current.environment?.values || [], server.baseUrl);
    await postman(apiKey, 'PUT', `/environments/${encodeURIComponent(uid)}`, {
      environment: { name, values },
    });
    console.log(`sync-postman: updated env "${name}" uid=${uid} baseUrl=${server.baseUrl}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(SPEC_PATH)) fail(`missing ${SPEC_PATH}`);

  const rawYaml = fs.readFileSync(SPEC_PATH, 'utf8');
  const doc = yaml.load(rawYaml);
  const servers = serversFromSpec(doc);
  const collection = await convertOpenApi(rawYaml);
  assertCollectionShape(collection);

  // Keep Run in Postman consumers on {{baseUrl}} + {{apiKey}}; first server seeds default.
  collection.variable = [
    { key: 'baseUrl', value: servers[0].baseUrl, type: 'string' },
    { key: 'apiKey', value: '', type: 'string' },
  ];

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(collection, null, 2));
  console.log(`sync-postman: wrote ${args.out}`);

  if (args.dryRun) {
    console.log('sync-postman: dry-run complete (no Postman API writes)');
    return;
  }

  const apiKey = process.env.POSTMAN_API_KEY;
  let collectionUid = process.env.POSTMAN_COLLECTION_UID || '';
  const workspaceId = process.env.POSTMAN_WORKSPACE_ID || '';
  if (!apiKey) fail('POSTMAN_API_KEY is required (or use --dry-run)');
  if (!collectionUid && !args.createCollection) {
    fail('POSTMAN_COLLECTION_UID is required (or pass --create-collection)');
  }

  // Drop converter-generated id so Postman binds writes to the URL / workspace uid.
  if (collection.info) delete collection.info._postman_id;

  const title = collection.info?.name || 'Temi RESTful API';

  if (collectionUid) {
    const probe = await postmanRaw(apiKey, 'GET', `/collections/${encodeURIComponent(collectionUid)}`);
    if (!probe.ok) {
      const listed = await listWorkspaceCollections(apiKey, workspaceId);
      const byName = listed.find((c) => c.name === title);
      console.error(
        `sync-postman: collection uid=${collectionUid} → ${probe.status} for this API key.`,
      );
      console.error(
        'sync-postman: Run in Postman can still work for the public while the Collections API returns 404 — ' +
          'Postman hides resources the key owner cannot see. Prefer fixing key access over creating a new collection.',
      );
      console.error(
        'sync-postman: use an API key from an account that is Editor (or owner) on the public workspace ' +
          `(workspace ${workspaceId || '(set POSTMAN_WORKSPACE_ID)'}, collection owner prefix ${collectionUid.split('-')[0]}).`,
      );
      console.error(`sync-postman: collections visible to this key:\n${formatCollectionHint(listed)}`);
      if (byName) {
        console.error(
          `sync-postman: found same-name collection uid=${byName.uid} — set POSTMAN_COLLECTION_UID to that only if it is the intended Public Collection.`,
        );
      }
      if (!args.createCollection) {
        fail(
          'Fix POSTMAN_API_KEY workspace access (recommended), or re-run with --create-collection only if you intentionally replace the Public Collection + YAML button.',
        );
      }
      collectionUid = '';
    }
  }

  if (!collectionUid) {
    if (!args.createCollection) fail('POSTMAN_COLLECTION_UID is empty');
    if (!workspaceId) fail('--create-collection requires POSTMAN_WORKSPACE_ID');

    const listed = await listWorkspaceCollections(apiKey, workspaceId);
    const existing = listed.find((c) => c.name === title);
    if (existing) {
      collectionUid = existing.uid;
      console.log(
        `sync-postman: reusing existing workspace collection "${title}" uid=${collectionUid}`,
      );
      printNewUidInstructions(collectionUid, workspaceId);
    } else {
      const created = await postman(
        apiKey,
        'POST',
        `/collections?workspace=${encodeURIComponent(workspaceId)}`,
        { collection },
      );
      collectionUid = created.collection?.uid;
      if (!collectionUid) fail(`create collection response missing uid: ${JSON.stringify(created)}`);
      console.log(`sync-postman: created collection uid=${collectionUid}`);
      printNewUidInstructions(collectionUid, workspaceId);

      if (!args.skipEnvs) {
        await syncEnvironments(apiKey, servers, args);
      }
      console.log('sync-postman: done (created)');
      return;
    }
  }

  await postman(apiKey, 'PUT', `/collections/${encodeURIComponent(collectionUid)}`, {
    collection,
  });
  console.log(`sync-postman: updated collection uid=${collectionUid}`);

  const verify = await postman(apiKey, 'GET', `/collections/${encodeURIComponent(collectionUid)}`);
  const remote = verify.collection;
  if (!remote) fail('GET collection returned no collection');
  assertCollectionShape(remote);
  console.log(`sync-postman: verified remote collection name="${remote.info?.name}"`);

  if (!args.skipEnvs) {
    await syncEnvironments(apiKey, servers, args);
  }

  console.log('sync-postman: done');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
