import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import dotenv from 'dotenv';
import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { buildPlayerPath } from '../src/lib/player-slug.mjs';

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });

const DEFAULT_MIN_OVR = 110;
const DEFAULT_MAX_OVR = 124;
const DEFAULT_CONCURRENCY = 8;
const DEFAULT_MIN_DELAY_MS = 100;
const DEFAULT_MAX_DELAY_MS = 220;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_TUNNEL_PORT = 15443;
const CIRCUIT_BREAKER_THRESHOLD = 3;
const RENDERZ_BASE_URL = 'https://renderz.app/player';
const ZENITH_BASE_URL = 'https://zenithfcm.com';

function detachString(value) {
  const s = String(value || '');
  return s ? Buffer.from(s, 'utf8').toString('utf8') : '';
}

export function detectAntiBotChallenge(status, html) {
  if (status === 403 || status === 503) {
    const sample = String(html || '').slice(0, 8000).toLowerCase();
    return (
      sample.includes('cf-turnstile') ||
      sample.includes('challenge-platform') ||
      sample.includes('just a moment...') ||
      sample.includes('attention required! | cloudflare') ||
      sample.includes('g-recaptcha') ||
      sample.includes('hcaptcha')
    );
  }
  return false;
}

function toPositiveInt(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const num = Number.parseInt(String(raw), 10);
  return Number.isInteger(num) && num > 0 ? num : null;
}

/**
 * Parses Star Signings Price (shards BUY & SELL) from a Renderz SSR player page.
 * Strictly checks `STAR_SHARD_S` currency image so coins or other currencies are never confused with shards.
 */
export function parseRenderzShardsHtml(html, expectedPlayerId, finalUrl = '') {
  const sourceHtml = String(html || '');
  const expectedIdStr = String(expectedPlayerId || '').trim();

  const canonicalMatch = sourceHtml.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i);
  const canonicalUrl = canonicalMatch ? detachString(canonicalMatch[1].trim()) : '';
  const canonicalIdMatch = canonicalUrl.match(/\/player\/(\d+)(?:-|$)/);
  const canonicalId = canonicalIdMatch ? detachString(canonicalIdMatch[1]) : '';

  const finalUrlIdMatch = String(finalUrl || '').match(/\/player\/(\d+)(?:-|$)/);
  const finalUrlId = finalUrlIdMatch ? detachString(finalUrlIdMatch[1]) : '';
  if (expectedIdStr && finalUrlId && finalUrlId !== expectedIdStr) {
    return {
      ok: false,
      status: 'id_mismatch',
      shardsBuy: null,
      shardsSell: null,
      hasShards: false,
      auctionable: null,
      canonicalId,
      renderzOvr: null
    };
  }

  const titleMatch = sourceHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = titleMatch ? detachString(titleMatch[1].replace(/\s+/g, ' ').trim()) : '';
  const ovrMatch = pageTitle.match(/\b(\d{2,3})\s+OVR\b/i);
  const renderzOvr = ovrMatch ? Number.parseInt(ovrMatch[1], 10) : null;

  const aucBoolMatch = sourceHtml.match(/auctionable\s*:\s*(true|false)/);
  const auctionable = aucBoolMatch ? aucBoolMatch[1] === 'true' : null;

  // Match the embedded SvelteKit `auction:{...}` block directly adjacent to the player record.
  const auctionMatch = sourceHtml.match(/auction\s*:\s*\{([^}]*)\}/);
  let shardsBuy = null;
  let shardsSell = null;

  if (auctionMatch?.[1]) {
    const block = auctionMatch[1];
    const purchaseCurMatch = block.match(/purchaseCurrencyImage\s*:\s*"([^"]*)"/);
    const sellCurMatch = block.match(/sellCurrencyImage\s*:\s*"([^"]*)"/);
    const purchaseCur = purchaseCurMatch ? purchaseCurMatch[1] : '';
    const sellCur = sellCurMatch ? sellCurMatch[1] : '';

    if (/STAR_SHARD_S/i.test(purchaseCur)) {
      const buyMatch = block.match(/purchasePrice\s*:\s*(\d+)/);
      shardsBuy = buyMatch ? toPositiveInt(buyMatch[1]) : null;
    }

    if (/STAR_SHARD_S/i.test(sellCur)) {
      const sellMatch = block.match(/sellPrice\s*:\s*(\d+)/);
      shardsSell = sellMatch ? toPositiveInt(sellMatch[1]) : null;
    }
  }

  const hasShards = shardsBuy !== null || shardsSell !== null;

  return {
    ok: true,
    status: hasShards ? 'has_shards' : 'no_shards',
    shardsBuy,
    shardsSell,
    hasShards,
    auctionable,
    canonicalId,
    renderzOvr
  };
}

export function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function parseArgs(argv) {
  const args = {
    minOvr: DEFAULT_MIN_OVR,
    maxOvr: DEFAULT_MAX_OVR,
    concurrency: DEFAULT_CONCURRENCY,
    minDelayMs: DEFAULT_MIN_DELAY_MS,
    maxDelayMs: DEFAULT_MAX_DELAY_MS,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    maxRetries: DEFAULT_MAX_RETRIES,
    tunnelPort: DEFAULT_TUNNEL_PORT,
    directDb: process.env.ZENITH_DB_DIRECT === 'true',
    outDir: path.resolve(process.cwd(), 'tmp'),
    canonicalHints: [],
    progressEvery: 200,
    fresh: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--fresh') {
      args.fresh = true;
      continue;
    }
    if (token === '--direct-db') {
      args.directDb = true;
      continue;
    }
    if (!token.startsWith('--')) continue;
    const [rawKey, inlineVal] = token.split('=');
    const key = rawKey.slice(2);
    const val = inlineVal !== undefined ? inlineVal : argv[++i];
    if (val === undefined) continue;

    if (key === 'min-ovr') args.minOvr = Number.parseInt(val, 10);
    else if (key === 'max-ovr') args.maxOvr = Number.parseInt(val, 10);
    else if (key === 'concurrency') args.concurrency = Math.max(1, Math.min(10, Number.parseInt(val, 10)));
    else if (key === 'min-delay-ms') args.minDelayMs = Math.max(0, Number.parseInt(val, 10));
    else if (key === 'max-delay-ms') args.maxDelayMs = Math.max(args.minDelayMs, Number.parseInt(val, 10));
    else if (key === 'timeout-ms') args.timeoutMs = Math.max(1000, Number.parseInt(val, 10));
    else if (key === 'max-retries') args.maxRetries = Math.max(0, Number.parseInt(val, 10));
    else if (key === 'tunnel-port') args.tunnelPort = Number.parseInt(val, 10);
    else if (key === 'progress-every') args.progressEvery = Math.max(1, Number.parseInt(val, 10));
    else if (key === 'out-dir') args.outDir = path.resolve(val);
    else if (key === 'canonical-hints') args.canonicalHints.push(path.resolve(val));
  }

  if (!Number.isFinite(args.minOvr) || !Number.isFinite(args.maxOvr) || args.minOvr <= 0 || args.maxOvr < args.minOvr) {
    throw new Error(`Invalid OVR range: min=${args.minOvr}, max=${args.maxOvr}`);
  }
  return args;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomBetween(min, max) {
  if (max <= min) return min;
  return Math.floor(min + Math.random() * (max - min));
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return null;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 60_000);
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), 60_000);
  }
  return null;
}

async function openTunnel(port) {
  const tunnel = spawn(
    'ssh',
    [
      '-N',
      '-L', `${port}:127.0.0.1:5432`,
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=10',
      'zenith'
    ],
    { stdio: 'pipe', windowsHide: true }
  );

  let stderr = '';
  tunnel.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 12_000;
    const onExit = (code) => reject(new Error(`SSH tunnel exited with code ${code}: ${stderr.trim()}`));
    tunnel.once('exit', onExit);
    const check = () => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        tunnel.off('exit', onExit);
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() >= deadline) {
          tunnel.off('exit', onExit);
          tunnel.kill();
          reject(new Error(`Timed out waiting for SSH tunnel: ${stderr.trim()}`));
        } else {
          setTimeout(check, 200);
        }
      });
    };
    check();
  });

  return tunnel;
}

async function fetchTargetPlayersFromDb(args) {
  const rawDbUrl = process.env.DATABASE_URL;
  if (!rawDbUrl) {
    throw new Error('DATABASE_URL is not set in environment or .env.local');
  }

  let tunnel = null;
  let connectionString = rawDbUrl;

  if (!args.directDb) {
    tunnel = await openTunnel(args.tunnelPort);
    const parsed = new URL(rawDbUrl);
    parsed.hostname = '127.0.0.1';
    parsed.port = String(args.tunnelPort);
    connectionString = parsed.toString();
  }

  const pool = new pg.Pool({
    connectionString,
    max: 2,
    connectionTimeoutMillis: 10_000
  });

  try {
    const res = await pool.query(
      `
        SELECT
          player_id::text AS player_id,
          id::text AS record_id,
          name,
          ovr,
          position,
          event,
          is_untradable
        FROM player_stats
        WHERE ovr BETWEEN $1 AND $2
          AND rank = 0
        ORDER BY ovr DESC, player_id ASC
      `,
      [args.minOvr, args.maxOvr]
    );
    return res.rows;
  } finally {
    await pool.end();
    if (tunnel?.exitCode === null) tunnel.kill();
  }
}

async function loadCanonicalHints(hintPaths) {
  const map = new Map();
  for (const hintPath of hintPaths) {
    try {
      const raw = await fs.readFile(hintPath, 'utf8');
      const data = JSON.parse(raw);
      const rows = Array.isArray(data?.rows) ? data.rows : [];
      for (const row of rows) {
        const pid = String(row?.player_id || '').trim();
        const cid = String(row?.canonical_id || '').trim();
        if (pid && cid && /^\d+$/.test(cid)) {
          map.set(pid, cid);
        }
      }
    } catch (err) {
      console.warn(`[shards-preview] Warning: failed to load hints from ${hintPath}: ${err.message}`);
    }
  }
  return map;
}

async function fetchRenderzShards(targetId, args) {
  const url = `${RENDERZ_BASE_URL}/${encodeURIComponent(targetId)}`;

  for (let attempt = 0; attempt <= args.maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), args.timeoutMs);

    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; ZenithFCM-ShardSync/1.0; +https://zenithfcm.com)',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9'
        }
      });

      const html = await res.text();
      clearTimeout(timer);

      if (detectAntiBotChallenge(res.status, html)) {
        return {
          ok: false,
          status: 'blocked_antibot',
          shardsBuy: null,
          shardsSell: null,
          hasShards: false,
          auctionable: null,
          canonicalId: '',
          renderzOvr: null,
          httpStatus: res.status,
          finalUrl: res.url,
          fatalCircuit: true,
          error: `Anti-bot challenge detected (HTTP ${res.status})`
        };
      }

      if (res.status === 404) {
        return {
          ok: false,
          status: 'not_found',
          shardsBuy: null,
          shardsSell: null,
          hasShards: false,
          auctionable: null,
          canonicalId: '',
          renderzOvr: null,
          httpStatus: 404,
          finalUrl: res.url,
          error: 'Renderz returned 404'
        };
      }

      if (res.status === 429 || res.status >= 500) {
        if (attempt < args.maxRetries) {
          const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
          const backoffMs = retryAfterMs ?? (Math.min(1000 * 2 ** attempt, 16_000) + randomBetween(150, 600));
          await sleep(backoffMs);
          continue;
        }
        return {
          ok: false,
          status: res.status === 429 ? 'rate_limited' : 'http_error',
          shardsBuy: null,
          shardsSell: null,
          hasShards: false,
          auctionable: null,
          canonicalId: '',
          renderzOvr: null,
          httpStatus: res.status,
          finalUrl: res.url,
          error: `HTTP ${res.status} after ${args.maxRetries + 1} attempts`
        };
      }

      if (!res.ok) {
        return {
          ok: false,
          status: 'http_error',
          shardsBuy: null,
          shardsSell: null,
          hasShards: false,
          auctionable: null,
          canonicalId: '',
          renderzOvr: null,
          httpStatus: res.status,
          finalUrl: res.url,
          error: `Unexpected HTTP ${res.status}`
        };
      }

      const parsed = parseRenderzShardsHtml(html, targetId, res.url);
      return {
        ...parsed,
        httpStatus: res.status,
        finalUrl: res.url,
        error: parsed.ok ? '' : `Parse status: ${parsed.status}`
      };
    } catch (err) {
      clearTimeout(timer);
      const message = err?.name === 'AbortError'
        ? `Request timed out after ${args.timeoutMs}ms`
        : (err instanceof Error ? err.message : String(err));

      if (attempt < args.maxRetries) {
        const backoffMs = Math.min(1000 * 2 ** attempt, 16_000) + randomBetween(150, 600);
        await sleep(backoffMs);
        continue;
      }
      return {
        ok: false,
        status: 'network_error',
        shardsBuy: null,
        shardsSell: null,
        hasShards: false,
        auctionable: null,
        canonicalId: '',
        renderzOvr: null,
        httpStatus: null,
        finalUrl: url,
        error: message
      };
    }
  }

  return {
    ok: false,
    status: 'network_error',
    shardsBuy: null,
    shardsSell: null,
    hasShards: false,
    auctionable: null,
    canonicalId: '',
    renderzOvr: null,
    httpStatus: null,
    finalUrl: url,
    error: 'Exhausted retry loop'
  };
}

async function loadCheckpoint(checkpointPath) {
  const map = new Map();
  try {
    const content = await fs.readFile(checkpointPath, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        if (entry?.target_id) map.set(String(entry.target_id), entry);
      } catch {
        // Ignore truncated trailing line if interrupted mid-write.
      }
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  return map;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await fs.mkdir(args.outDir, { recursive: true });

  const rangeLabel = args.minOvr === args.maxOvr ? `${args.minOvr}` : `${args.minOvr}-${args.maxOvr}`;
  const prefix = `renderz-shards-ovr-${rangeLabel}`;
  const checkpointPath = path.join(args.outDir, `${prefix}.checkpoint.jsonl`);
  const previewJsonPath = path.join(args.outDir, `${prefix}.preview.json`);
  const previewCsvPath = path.join(args.outDir, `${prefix}.preview.csv`);

  if (args.fresh) {
    await fs.rm(checkpointPath, { force: true });
  }

  console.log(`[shards-preview] Loading base OVR ${rangeLabel} players from DB (read-only)...`);
  const players = await fetchTargetPlayersFromDb(args);
  const hints = await loadCanonicalHints(args.canonicalHints);
  console.log(`[shards-preview] Loaded ${players.length} base players and ${hints.size} canonical twin hints.`);

  // Deduplicate fetch targets: tradeable cards with a known canonical untradeable twin fetch the twin ONCE.
  const targetByPlayerId = new Map();
  const uniqueTargetIdsSet = new Set();
  for (const p of players) {
    const pid = String(p.player_id);
    const hint = hints.get(pid);
    const targetId = hint && /^\d+$/.test(hint) ? hint : pid;
    targetByPlayerId.set(pid, targetId);
    uniqueTargetIdsSet.add(targetId);
  }
  const uniqueTargetIds = Array.from(uniqueTargetIdsSet);
  console.log(`[shards-preview] Deduplicated ${players.length} players -> ${uniqueTargetIds.length} unique Renderz pages to check.`);

  const fetchedCache = await loadCheckpoint(checkpointPath);
  const pendingTargets = uniqueTargetIds.filter((id) => !fetchedCache.has(id));
  console.log(`[shards-preview] Resuming: ${fetchedCache.size} target pages cached, ${pendingTargets.length} to fetch.`);

  const fetchBatch = async (ids, label) => {
    if (ids.length === 0) return null;
    const handle = await fs.open(checkpointPath, 'a');
    let nextIndex = 0;
    let consecutiveBlocks = 0;
    let abortedReason = null;
    let processedNow = 0;
    let withShardsNow = 0;
    let extraBackoffMs = 0;
    const startedAt = Date.now();

    const worker = async (workerId) => {
      await sleep(workerId * randomBetween(80, 160));
      while (!abortedReason) {
        const idx = nextIndex++;
        if (idx >= ids.length) break;
        const targetId = ids[idx];

        const result = await fetchRenderzShards(targetId, args);
        if (result.fatalCircuit) {
          abortedReason = result.error;
          console.error(`[shards-preview] CIRCUIT BREAKER TRIGGERED: ${result.error}`);
          break;
        }

        if (result.status === 'rate_limited') {
          consecutiveBlocks += 1;
          extraBackoffMs = Math.min(extraBackoffMs + 500, 3000);
          if (consecutiveBlocks >= CIRCUIT_BREAKER_THRESHOLD) {
            abortedReason = `Hit ${consecutiveBlocks} consecutive 429 rate-limit responses`;
            console.error(`[shards-preview] CIRCUIT BREAKER TRIGGERED: ${abortedReason}`);
            break;
          }
        } else {
          consecutiveBlocks = 0;
          if (extraBackoffMs > 0) extraBackoffMs = Math.max(0, extraBackoffMs - 10);
        }

        const record = {
          target_id: targetId,
          shards_buy: result.shardsBuy,
          shards_sell: result.shardsSell,
          has_shards: Boolean(result.hasShards),
          auctionable: result.auctionable,
          canonical_id: result.canonicalId || '',
          renderz_ovr: result.renderzOvr ?? null,
          renderz_url: result.finalUrl || `${RENDERZ_BASE_URL}/${targetId}`,
          http_status: result.httpStatus,
          status: result.status,
          error: result.error || '',
          fetched_at: new Date().toISOString()
        };

        await handle.write(`${JSON.stringify(record)}\n`);
        fetchedCache.set(targetId, record);
        processedNow += 1;
        if (record.has_shards) withShardsNow += 1;

        if (processedNow % args.progressEvery === 0 || processedNow === ids.length) {
          const elapsedSec = Math.max(1, (Date.now() - startedAt) / 1000);
          const rate = processedNow / elapsedSec;
          const remaining = ids.length - processedNow;
          const etaMin = rate > 0 ? (remaining / rate) / 60 : 0;
          console.log(
            `[shards-preview] ${label}: ${processedNow}/${ids.length} (with_shards=${withShardsNow}, rate=${rate.toFixed(2)}/s, eta=${etaMin.toFixed(1)}m)`
          );
        }

        if (idx < ids.length - 1 && !abortedReason) {
          await sleep(randomBetween(args.minDelayMs, args.maxDelayMs) + extraBackoffMs);
        }
      }
    };

    try {
      await Promise.all(
        Array.from({ length: Math.min(args.concurrency, ids.length) }, (_, i) => worker(i))
      );
    } finally {
      await handle.close();
    }
    return abortedReason;
  };

  let abortReason = await fetchBatch(pendingTargets, 'Pass 1');

  // Pass 2: for any fetched target that had no shards and pointed to a different canonical twin ID we haven't fetched yet
  // (e.g., OVR 124 cards which didn't have canonical hints from the event preview).
  if (!abortReason) {
    const missingCanonicalSet = new Set();
    for (const targetId of uniqueTargetIds) {
      const rec = fetchedCache.get(targetId);
      if (rec && !rec.has_shards && rec.canonical_id && rec.canonical_id !== targetId && !fetchedCache.has(rec.canonical_id)) {
        missingCanonicalSet.add(rec.canonical_id);
      }
    }
    const missingCanonicalIds = Array.from(missingCanonicalSet);
    if (missingCanonicalIds.length > 0) {
      console.log(`[shards-preview] Pass 2: checking ${missingCanonicalIds.length} newly discovered canonical twin IDs...`);
      abortReason = await fetchBatch(missingCanonicalIds, 'Pass 2');
    }
  }

  if (abortReason) {
    process.exitCode = 2;
    console.error(`[shards-preview] Stopped safely after saving progress: ${abortReason}`);
  }

  // Assemble player-level preview rows across both untradeable and tradeable twins.
  const rows = [];
  const statusCounts = {};
  const byOvr = {};
  let withShards = 0;
  let withoutShards = 0;
  let viaTwin = 0;
  let nonOk = 0;

  for (const p of players) {
    const pid = String(p.player_id);
    const initialTargetId = targetByPlayerId.get(pid);
    let sourceRec = fetchedCache.get(initialTargetId);
    let resolvedFromId = initialTargetId;

    if (sourceRec && !sourceRec.has_shards && sourceRec.canonical_id && sourceRec.canonical_id !== initialTargetId) {
      const twinRec = fetchedCache.get(sourceRec.canonical_id);
      if (twinRec) {
        sourceRec = twinRec;
        resolvedFromId = twinRec.target_id;
      }
    }

    if (!sourceRec) continue;

    // If a twin card had a different OVR than our DB row (beyond small live upgrade tolerance), guard it.
    const fromTwin = resolvedFromId !== pid;
    const status = sourceRec.status;
    statusCounts[status] = (statusCounts[status] || 0) + 1;

    if (sourceRec.has_shards) {
      withShards += 1;
      if (fromTwin) viaTwin += 1;
    } else if (sourceRec.status === 'no_shards') {
      withoutShards += 1;
    } else {
      nonOk += 1;
    }

    if (!byOvr[p.ovr]) byOvr[p.ovr] = { total: 0, with_shards: 0, no_shards: 0, errors: 0 };
    byOvr[p.ovr].total += 1;
    if (sourceRec.has_shards) byOvr[p.ovr].with_shards += 1;
    else if (sourceRec.status === 'no_shards') byOvr[p.ovr].no_shards += 1;
    else byOvr[p.ovr].errors += 1;

    let zenithUrl = '';
    try {
      zenithUrl = `${ZENITH_BASE_URL}${buildPlayerPath({
        name: p.name,
        ovr: p.ovr,
        playerId: pid,
        recordId: p.record_id
      })}`;
    } catch {
      zenithUrl = `${ZENITH_BASE_URL}/player/${pid}`;
    }

    rows.push({
      player_id: pid,
      record_id: String(p.record_id || ''),
      name: String(p.name || ''),
      ovr: Number(p.ovr),
      position: String(p.position || ''),
      event: String(p.event || ''),
      is_untradable: String(p.is_untradable ?? ''),
      shards_buy: sourceRec.shards_buy,
      shards_sell: sourceRec.shards_sell,
      has_shards: sourceRec.has_shards,
      resolved_from_id: resolvedFromId,
      from_twin: fromTwin,
      renderz_ovr: sourceRec.renderz_ovr,
      status,
      error: sourceRec.error || '',
      zenith_url: zenithUrl,
      renderz_url: sourceRec.renderz_url
    });
  }

  const summary = {
    total_players: rows.length,
    unique_pages_fetched: fetchedCache.size,
    with_shards: withShards,
    without_shards: withoutShards,
    non_ok: nonOk,
    resolved_via_twin: viaTwin,
    status_counts: statusCounts,
    by_ovr: byOvr
  };

  await fs.writeFile(
    previewJsonPath,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        mode: 'read_only_preview',
        db_table: 'player_stats',
        proposed_columns: ['shards_buy', 'shards_sell'],
        filter: { minOvr: args.minOvr, maxOvr: args.maxOvr, rank: 0 },
        summary,
        rows
      },
      null,
      2
    ),
    'utf8'
  );

  const csvHeaders = [
    'player_id', 'name', 'ovr', 'position', 'event', 'is_untradable',
    'shards_buy', 'shards_sell', 'from_twin', 'resolved_from_id',
    'status', 'error', 'zenith_url', 'renderz_url'
  ];
  const csvLines = [
    csvHeaders.join(','),
    ...rows.map((r) => csvHeaders.map((h) => escapeCsvCell(r[h])).join(','))
  ];
  await fs.writeFile(previewCsvPath, csvLines.join('\n'), 'utf8');

  console.log('\n[shards-preview] DONE (NO DATABASE CHANGES PERFORMED)');
  console.log('[shards-preview] Summary:', JSON.stringify(summary, null, 2));
  console.log(`[shards-preview] Preview JSON: ${previewJsonPath}`);
  console.log(`[shards-preview] Preview CSV:  ${previewCsvPath}`);
}

const isCliEntry =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  main().catch((err) => {
    console.error('[shards-preview] FATAL:', err);
    process.exit(1);
  });
}
