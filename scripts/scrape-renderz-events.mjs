import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import dotenv from 'dotenv';
import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { buildPlayerPath } from '../src/lib/player-slug.mjs';

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });

const DEFAULT_OVR = 124;
const DEFAULT_CONCURRENCY = 3;
const DEFAULT_MIN_DELAY_MS = 350;
const DEFAULT_MAX_DELAY_MS = 650;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_TUNNEL_PORT = 15434;
const CIRCUIT_BREAKER_THRESHOLD = 3;
const RENDERZ_BASE_URL = 'https://renderz.app/player';
const ZENITH_BASE_URL = 'https://zenithfcm.com';

const HTML_ENTITY_MAP = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
};

export function decodeHtmlEntities(input) {
  return String(input || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#([0-9]+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-z]+);/gi, (match, name) => HTML_ENTITY_MAP[name.toLowerCase()] ?? match);
}

export function normalizeWhitespace(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

// V8 retains the entire parent ~220KB HTML string when keeping a regex slice or .trim() result.
// Copying into a fresh flat string lets the HTML buffer be garbage collected immediately.
function detachString(value) {
  const s = String(value || '');
  return s ? Buffer.from(s, 'utf8').toString('utf8') : '';
}

export function detectAntiBotChallenge(status, html) {
  if (status === 403 || status === 503) {
    const sample = String(html || '').slice(0, 8000).toLowerCase();
    if (
      sample.includes('cf-turnstile') ||
      sample.includes('challenge-platform') ||
      sample.includes('just a moment...') ||
      sample.includes('attention required! | cloudflare') ||
      sample.includes('g-recaptcha') ||
      sample.includes('hcaptcha')
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Extracts card event metadata from a Renderz SSR player page.
 * Throws nothing on missing optional fields; returns explicit `status` and `error`
 * when the event banner cannot be reliably parsed.
 */
export function parseRenderzPlayerHtml(html, expectedPlayerId, finalUrl = '') {
  const sourceHtml = String(html || '');
  const expectedIdStr = String(expectedPlayerId || '').trim();

  const titleMatch = sourceHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = titleMatch ? detachString(normalizeWhitespace(decodeHtmlEntities(titleMatch[1]))) : '';

  const cardIdx = sourceHtml.indexOf('data-player-card');
  let eventBanner = '';
  let cardUiStyle = '';

  if (cardIdx !== -1) {
    const beforeCard = sourceHtml.slice(Math.max(0, cardIdx - 800), cardIdx);
    const bannerMatch = beforeCard.match(
      /rounded-t-lg[^>]*border-b[^>]*>\s*<span>([\s\S]*?)<\/span>\s*<\/span>/i
    );
    if (bannerMatch) {
      eventBanner = detachString(normalizeWhitespace(decodeHtmlEntities(bannerMatch[1].replace(/<[^>]+>/g, ''))));
    } else {
      // Fallback: last nested <span>text</span> inside the card header container immediately preceding data-player-card.
      const fallbackSpans = [...beforeCard.matchAll(/<span>([^<]+)<\/span>\s*<\/span>/gi)];
      if (fallbackSpans.length > 0) {
        eventBanner = detachString(normalizeWhitespace(decodeHtmlEntities(fallbackSpans[fallbackSpans.length - 1][1])));
      }
    }

    const cardTagSlice = sourceHtml.slice(cardIdx, cardIdx + 220);
    const classMatch = cardTagSlice.match(/card-size-lg\s+([a-z0-9_-]+)/i);
    if (classMatch) {
      cardUiStyle = detachString(classMatch[1].trim());
    }
  }

  // Extract Renderz's internal source string (e.g., "PROGRAM_ICONS") from the embedded SvelteKit payload.
  const sourceMatch = sourceHtml.match(/source\s*:\s*"([^"]+)"/);
  const renderzSource = sourceMatch ? detachString(normalizeWhitespace(decodeHtmlEntities(sourceMatch[1]))) : '';

  // Renderz often points <link rel="canonical"> at a tradeable twin card (e.g. id+1) for SEO dedup,
  // so verify identity against the actual final response URL when available, and keep canonicalId as info.
  const canonicalMatch = sourceHtml.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i);
  const canonicalUrl = canonicalMatch ? detachString(canonicalMatch[1].trim()) : '';
  const canonicalIdMatch = canonicalUrl.match(/\/player\/(\d+)(?:-|$)/);
  const canonicalId = canonicalIdMatch ? detachString(canonicalIdMatch[1]) : '';

  const finalUrlIdMatch = String(finalUrl || '').match(/\/player\/(\d+)(?:-|$)/);
  const finalUrlId = finalUrlIdMatch ? finalUrlIdMatch[1] : '';
  const idToVerify = finalUrlId || canonicalId;
  const idMismatch = Boolean(expectedIdStr && idToVerify && idToVerify !== expectedIdStr);

  // Sanity-check rating in title (e.g. "Gareth Bale 124 OVR RW - Icons | FC Mobile | RenderZ").
  const titleOvrMatch = pageTitle.match(/\b(\d{2,3})\s+OVR\b/i);
  const renderzOvr = titleOvrMatch ? Number.parseInt(titleOvrMatch[1], 10) : null;

  if (!eventBanner) {
    return {
      ok: false,
      status: cardIdx === -1 ? 'card_not_found' : 'banner_not_found',
      eventName: '',
      renderzSource,
      cardUiStyle,
      pageTitle,
      canonicalUrl,
      canonicalId,
      renderzOvr,
      idMismatch
    };
  }

  if (idMismatch) {
    return {
      ok: false,
      status: 'id_mismatch',
      eventName: eventBanner,
      renderzSource,
      cardUiStyle,
      pageTitle,
      canonicalUrl,
      canonicalId,
      renderzOvr,
      idMismatch: true
    };
  }

  return {
    ok: true,
    status: 'ok',
    eventName: eventBanner,
    renderzSource,
    cardUiStyle,
    pageTitle,
    canonicalUrl,
    canonicalId,
    renderzOvr,
    idMismatch: false
  };
}

export function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildSummary(rows) {
  const statusCounts = {};
  const newEventCounts = {};
  const currentEventCounts = {};
  const mappingCounts = {};
  const anomalies = [];

  for (const row of rows) {
    statusCounts[row.status] = (statusCounts[row.status] || 0) + 1;
    currentEventCounts[row.current_event || '(empty)'] = (currentEventCounts[row.current_event || '(empty)'] || 0) + 1;
    if (row.status === 'ok') {
      newEventCounts[row.renderz_event_name] = (newEventCounts[row.renderz_event_name] || 0) + 1;
      const mapKey = `${row.current_event || '(empty)'} -> ${row.renderz_event_name}`;
      mappingCounts[mapKey] = (mappingCounts[mapKey] || 0) + 1;

      if (row.renderz_ovr !== null && Number.isFinite(row.ovr) && row.renderz_ovr !== row.ovr) {
        anomalies.push({
          player_id: row.player_id,
          name: row.name,
          reason: `OVR mismatch: zenith=${row.ovr}, renderz=${row.renderz_ovr}`
        });
      }
      if (row.renderz_event_name.length > 80) {
        anomalies.push({
          player_id: row.player_id,
          name: row.name,
          reason: `Long event text (${row.renderz_event_name.length} chars): ${row.renderz_event_name}`
        });
      }
    } else {
      anomalies.push({
        player_id: row.player_id,
        name: row.name,
        reason: `${row.status}: ${row.error || row.renderz_url}`
      });
    }
  }

  return {
    total: rows.length,
    statusCounts,
    distinctCurrentEvents: Object.keys(currentEventCounts).length,
    distinctRenderzEvents: Object.keys(newEventCounts).length,
    currentEventCounts: sortObjectByValueDesc(currentEventCounts),
    newEventCounts: sortObjectByValueDesc(newEventCounts),
    mappingCounts: sortObjectByValueDesc(mappingCounts),
    anomalies
  };
}

function sortObjectByValueDesc(obj) {
  return Object.fromEntries(
    Object.entries(obj).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  );
}

export function parseArgs(argv) {
  const args = {
    ovr: DEFAULT_OVR,
    minOvr: null,
    maxOvr: null,
    limit: null,
    concurrency: DEFAULT_CONCURRENCY,
    minDelayMs: DEFAULT_MIN_DELAY_MS,
    maxDelayMs: DEFAULT_MAX_DELAY_MS,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    maxRetries: DEFAULT_MAX_RETRIES,
    tunnelPort: DEFAULT_TUNNEL_PORT,
    directDb: process.env.ZENITH_DB_DIRECT === 'true',
    outDir: path.resolve(process.cwd(), 'tmp'),
    fresh: false,
    progressEvery: 10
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

    if (key === 'ovr') args.ovr = Number.parseInt(val, 10);
    else if (key === 'min-ovr') args.minOvr = Number.parseInt(val, 10);
    else if (key === 'max-ovr') args.maxOvr = Number.parseInt(val, 10);
    else if (key === 'limit') args.limit = Number.parseInt(val, 10);
    else if (key === 'concurrency') args.concurrency = Math.max(1, Math.min(12, Number.parseInt(val, 10)));
    else if (key === 'min-delay-ms') args.minDelayMs = Math.max(0, Number.parseInt(val, 10));
    else if (key === 'max-delay-ms') args.maxDelayMs = Math.max(args.minDelayMs, Number.parseInt(val, 10));
    else if (key === 'timeout-ms') args.timeoutMs = Math.max(1000, Number.parseInt(val, 10));
    else if (key === 'max-retries') args.maxRetries = Math.max(0, Number.parseInt(val, 10));
    else if (key === 'tunnel-port') args.tunnelPort = Number.parseInt(val, 10);
    else if (key === 'progress-every') args.progressEvery = Math.max(1, Number.parseInt(val, 10));
    else if (key === 'out-dir') args.outDir = path.resolve(val);
  }

  const hasRange = args.minOvr !== null || args.maxOvr !== null;
  if (hasRange) {
    if (args.minOvr === null) args.minOvr = args.ovr;
    if (args.maxOvr === null) args.maxOvr = args.ovr;
    if (!Number.isFinite(args.minOvr) || !Number.isFinite(args.maxOvr) || args.minOvr <= 0 || args.maxOvr < args.minOvr) {
      throw new Error(`Invalid OVR range: min=${args.minOvr}, max=${args.maxOvr}`);
    }
  } else {
    if (!Number.isFinite(args.ovr) || args.ovr <= 0) {
      throw new Error(`Invalid --ovr value: ${args.ovr}`);
    }
    args.minOvr = args.ovr;
    args.maxOvr = args.ovr;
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
    const params = [args.minOvr, args.maxOvr];
    let limitClause = '';
    if (args.limit !== null && Number.isFinite(args.limit) && args.limit > 0) {
      params.push(args.limit);
      limitClause = `LIMIT $${params.length}`;
    }

    const res = await pool.query(
      `
        SELECT
          player_id::text AS player_id,
          id::text AS record_id,
          name,
          ovr,
          position,
          event AS current_event,
          is_untradable,
          card_background
        FROM player_stats
        WHERE ovr BETWEEN $1 AND $2
          AND rank = 0
        ORDER BY ovr DESC, player_id ASC
        ${limitClause}
      `,
      params
    );
    return res.rows;
  } finally {
    await pool.end();
    if (tunnel?.exitCode === null) tunnel.kill();
  }
}

async function fetchRenderzPlayer(playerId, args) {
  const url = `${RENDERZ_BASE_URL}/${encodeURIComponent(playerId)}`;

  for (let attempt = 0; attempt <= args.maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), args.timeoutMs);

    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; ZenithFCM-EventSync/1.0; +https://zenithfcm.com)',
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
          httpStatus: 404,
          finalUrl: res.url,
          error: 'Renderz returned 404 Not Found'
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
          httpStatus: res.status,
          finalUrl: res.url,
          error: `HTTP ${res.status} after ${args.maxRetries + 1} attempts`
        };
      }

      if (!res.ok) {
        return {
          ok: false,
          status: 'http_error',
          httpStatus: res.status,
          finalUrl: res.url,
          error: `Unexpected HTTP ${res.status}`
        };
      }

      const parsed = parseRenderzPlayerHtml(html, playerId, res.url);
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
        httpStatus: null,
        finalUrl: url,
        error: message
      };
    }
  }

  return {
    ok: false,
    status: 'network_error',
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
        if (entry?.player_id) map.set(String(entry.player_id), entry);
      } catch {
        // Ignore a partial trailing line if the process crashed mid-write.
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
  const prefix = `renderz-events-ovr-${rangeLabel}`;
  const checkpointPath = path.join(args.outDir, `${prefix}.checkpoint.jsonl`);
  const previewJsonPath = path.join(args.outDir, `${prefix}.preview.json`);
  const previewCsvPath = path.join(args.outDir, `${prefix}.preview.csv`);

  if (args.fresh) {
    await fs.rm(checkpointPath, { force: true });
  }

  console.log(`[renderz-preview] Loading base OVR ${rangeLabel} players from DB (read-only)...`);
  const players = await fetchTargetPlayersFromDb(args);
  console.log(`[renderz-preview] Found ${players.length} base OVR ${rangeLabel} players.`);

  const completed = await loadCheckpoint(checkpointPath);
  const pending = players.filter((p) => !completed.has(String(p.player_id)));
  console.log(`[renderz-preview] Resuming: ${completed.size} cached, ${pending.length} to fetch.`);

  if (pending.length > 0) {
    const handle = await fs.open(checkpointPath, 'a');
    let nextIndex = 0;
    let consecutiveBlocks = 0;
    let abortedReason = null;
    let processedNow = 0;
    let okNow = 0;
    let failNow = 0;
    let extraBackoffMs = 0;
    const startedAt = Date.now();

    const worker = async (workerId) => {
      // Stagger initial worker start so requests don't burst simultaneously.
      await sleep(workerId * randomBetween(80, 180));

      while (!abortedReason) {
        const idx = nextIndex++;
        if (idx >= pending.length) break;
        const player = pending[idx];

        const result = await fetchRenderzPlayer(player.player_id, args);

        if (result.fatalCircuit) {
          abortedReason = result.error;
          console.error(`[renderz-preview] CIRCUIT BREAKER TRIGGERED: ${result.error}`);
          break;
        }

        if (result.status === 'rate_limited') {
          consecutiveBlocks += 1;
          extraBackoffMs = Math.min(extraBackoffMs + 500, 3000);
          if (consecutiveBlocks >= CIRCUIT_BREAKER_THRESHOLD) {
            abortedReason = `Hit ${consecutiveBlocks} consecutive 429 rate-limit responses`;
            console.error(`[renderz-preview] CIRCUIT BREAKER TRIGGERED: ${abortedReason}`);
            break;
          }
        } else {
          consecutiveBlocks = 0;
          if (extraBackoffMs > 0) extraBackoffMs = Math.max(0, extraBackoffMs - 10);
        }

        let zenithUrl = '';
        try {
          const slugPath = buildPlayerPath({
            name: player.name,
            ovr: player.ovr,
            playerId: player.player_id,
            recordId: player.record_id
          });
          zenithUrl = `${ZENITH_BASE_URL}${slugPath}`;
        } catch {
          zenithUrl = `${ZENITH_BASE_URL}/player/${player.player_id}`;
        }

        const record = {
          player_id: String(player.player_id),
          record_id: String(player.record_id || ''),
          name: String(player.name || ''),
          ovr: Number(player.ovr),
          position: String(player.position || ''),
          current_event: String(player.current_event || ''),
          renderz_event_name: result.eventName || '',
          renderz_source: result.renderzSource || '',
          card_ui_style: result.cardUiStyle || '',
          renderz_ovr: result.renderzOvr ?? null,
          canonical_id: result.canonicalId || '',
          page_title: result.pageTitle || '',
          zenith_url: zenithUrl,
          renderz_url: result.finalUrl || `${RENDERZ_BASE_URL}/${player.player_id}`,
          http_status: result.httpStatus,
          status: result.status,
          error: result.error || '',
          fetched_at: new Date().toISOString()
        };

        await handle.write(`${JSON.stringify(record)}\n`);
        completed.set(record.player_id, record);
        processedNow += 1;
        if (record.status === 'ok') okNow += 1;
        else failNow += 1;

        if (processedNow % args.progressEvery === 0 || processedNow === pending.length) {
          const elapsedSec = Math.max(1, (Date.now() - startedAt) / 1000);
          const rate = processedNow / elapsedSec;
          const remaining = pending.length - processedNow;
          const etaMin = rate > 0 ? (remaining / rate) / 60 : 0;
          console.log(
            `[renderz-preview] Progress: ${processedNow}/${pending.length} (cached=${completed.size}, ok=${okNow}, non_ok=${failNow}, rate=${rate.toFixed(2)}/s, eta=${etaMin.toFixed(1)}m, ovr=${record.ovr})`
          );
        }

        if (idx < pending.length - 1 && !abortedReason) {
          await sleep(randomBetween(args.minDelayMs, args.maxDelayMs) + extraBackoffMs);
        }
      }
    };

    try {
      await Promise.all(
        Array.from({ length: Math.min(args.concurrency, pending.length) }, (_, i) => worker(i))
      );
    } finally {
      await handle.close();
    }

    if (abortedReason) {
      process.exitCode = 2;
      console.error(`[renderz-preview] Stopped safely after saving progress: ${abortedReason}`);
    }
  }

  // Build ordered preview output matching the current DB query.
  const rows = players
    .map((p) => completed.get(String(p.player_id)))
    .filter(Boolean);

  const summary = buildSummary(rows);
  const previewPayload = {
    generated_at: new Date().toISOString(),
    mode: 'read_only_preview',
    db_table: 'player_stats',
    db_column: 'event',
    filter: args.minOvr === args.maxOvr
      ? { ovr: args.minOvr, rank: 0 }
      : { minOvr: args.minOvr, maxOvr: args.maxOvr, rank: 0 },
    summary,
    rows
  };

  await fs.writeFile(previewJsonPath, JSON.stringify(previewPayload, null, 2), 'utf8');

  const csvHeaders = [
    'player_id',
    'name',
    'ovr',
    'position',
    'current_event',
    'renderz_event_name',
    'renderz_source',
    'card_ui_style',
    'renderz_ovr',
    'status',
    'error',
    'zenith_url',
    'renderz_url'
  ];
  const csvLines = [
    csvHeaders.join(','),
    ...rows.map((r) => csvHeaders.map((h) => escapeCsvCell(r[h])).join(','))
  ];
  await fs.writeFile(previewCsvPath, csvLines.join('\n'), 'utf8');

  console.log('\n[renderz-preview] DONE (NO DATABASE WRITES PERFORMED)');
  console.log(`[renderz-preview] Total rows in preview: ${summary.total}`);
  console.log(`[renderz-preview] Status counts:`, summary.statusCounts);
  console.log(`[renderz-preview] Distinct current events: ${summary.distinctCurrentEvents}`);
  console.log(`[renderz-preview] Distinct Renderz events: ${summary.distinctRenderzEvents}`);
  console.log(`[renderz-preview] Anomalies: ${summary.anomalies.length}`);
  console.log(`[renderz-preview] Preview JSON: ${previewJsonPath}`);
  console.log(`[renderz-preview] Preview CSV:  ${previewCsvPath}`);
}

const isCliEntry =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  main().catch((err) => {
    console.error('[renderz-preview] FATAL:', err);
    process.exit(1);
  });
}
