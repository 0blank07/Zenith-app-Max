import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import dotenv from 'dotenv';
import pg from 'pg';
import { pathToFileURL } from 'node:url';

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });

const DEFAULT_TUNNEL_PORT = 15435;

const BASE_DISCLAIMER_REGEX = /\.\s*Base Player Items are subject to change with real-world developments\.?$/i;
const UCL_LEAGUE_PHASE_REGEX = /\.\s*When the League Phase ends, OVR \+2 for players from the top 8 teams, OVR \+1 for players from teams ranking between 9 to 24\.?$/i;
const BASE_ICONS_SENTENCE_REGEX = /\.\s*This Player is one of the best footballers of all time\.\s*Base Icons Version\.?$/i;

export function normalizeEventName(rawName, options = {}) {
  let value = String(rawName || '').trim();
  if (options.stripBaseDisclaimer) {
    value = value.replace(BASE_DISCLAIMER_REGEX, '').trim();
  }
  if (options.stripPromoSentences) {
    value = value.replace(UCL_LEAGUE_PHASE_REGEX, '').trim();
    value = value.replace(BASE_ICONS_SENTENCE_REGEX, '').trim();
  }
  if (options.normalizeQuotes) {
    value = value.replace(/[\u2018\u2019]/g, "'");
  }
  return value;
}

export function validatePreviewPayload(payload, options = {}) {
  if (!payload || !Array.isArray(payload.rows) || payload.rows.length === 0) {
    throw new Error('Preview payload has no rows.');
  }

  const seen = new Set();
  const updates = [];
  let skipped = 0;

  for (const row of payload.rows) {
    if (row?.status !== 'ok') {
      if (options.skipNonOk) {
        skipped += 1;
        continue;
      }
      throw new Error(`Refusing to apply: row ${row?.player_id} has status "${row?.status}" (expected "ok").`);
    }

    const playerId = Number.parseInt(String(row.player_id || '').trim(), 10);
    if (!Number.isInteger(playerId) || playerId <= 0) {
      throw new Error(`Invalid player_id in preview row: "${row?.player_id}".`);
    }
    if (seen.has(playerId)) {
      throw new Error(`Duplicate player_id in preview payload: ${playerId}.`);
    }
    seen.add(playerId);

    const newEvent = normalizeEventName(row.renderz_event_name, options);
    if (!newEvent) {
      throw new Error(`Empty renderz_event_name for player_id ${playerId}.`);
    }

    updates.push({
      player_id: playerId,
      name: String(row.name || ''),
      old_event: String(row.current_event || ''),
      new_event: newEvent
    });
  }

  if (options.returnMeta) {
    return { updates, skipped };
  }
  return updates;
}

function parseArgs(argv) {
  const args = {
    input: null,
    backupDir: null,
    expectedRanksPerPlayer: 6,
    allowVariableRanks: false,
    skipNonOk: false,
    stripBaseDisclaimer: false,
    stripPromoSentences: false,
    normalizeQuotes: false,
    tunnelPort: DEFAULT_TUNNEL_PORT,
    directDb: process.env.ZENITH_DB_DIRECT === 'true',
    dryRun: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dry-run') {
      args.dryRun = true;
      continue;
    }
    if (token === '--direct-db') {
      args.directDb = true;
      continue;
    }
    if (token === '--allow-variable-ranks') {
      args.allowVariableRanks = true;
      continue;
    }
    if (token === '--skip-non-ok') {
      args.skipNonOk = true;
      continue;
    }
    if (token === '--strip-base-disclaimer') {
      args.stripBaseDisclaimer = true;
      continue;
    }
    if (token === '--strip-promo-sentences') {
      args.stripPromoSentences = true;
      continue;
    }
    if (token === '--normalize-quotes') {
      args.normalizeQuotes = true;
      continue;
    }
    if (!token.startsWith('--')) continue;
    const [rawKey, inlineVal] = token.split('=');
    const key = rawKey.slice(2);
    const val = inlineVal !== undefined ? inlineVal : argv[++i];
    if (val === undefined) continue;

    if (key === 'input') args.input = path.resolve(val);
    else if (key === 'backup-dir') args.backupDir = path.resolve(val);
    else if (key === 'tunnel-port') args.tunnelPort = Number.parseInt(val, 10);
    else if (key === 'expected-ranks-per-player') args.expectedRanksPerPlayer = Number.parseInt(val, 10);
  }

  if (!args.input) {
    throw new Error('Missing required --input <preview.json> argument.');
  }
  if (!args.backupDir) {
    args.backupDir = path.dirname(args.input);
  }
  return args;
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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rawJson = await fs.readFile(args.input, 'utf8');
  const payload = JSON.parse(rawJson);
  const { updates, skipped } = validatePreviewPayload(payload, {
    skipNonOk: args.skipNonOk,
    stripBaseDisclaimer: args.stripBaseDisclaimer,
    stripPromoSentences: args.stripPromoSentences,
    normalizeQuotes: args.normalizeQuotes,
    returnMeta: true
  });
  const playerIds = updates.map((u) => u.player_id);
  const newEvents = updates.map((u) => u.new_event);

  const okRows = payload.rows.filter((r) => r?.status === 'ok');
  const strippedCount = args.stripBaseDisclaimer
    ? okRows.filter((r) => BASE_DISCLAIMER_REGEX.test(String(r?.renderz_event_name || '').trim())).length
    : 0;
  const promoStrippedCount = args.stripPromoSentences
    ? okRows.filter((r) => {
      const s = String(r?.renderz_event_name || '').trim();
      return UCL_LEAGUE_PHASE_REGEX.test(s) || BASE_ICONS_SENTENCE_REGEX.test(s);
    }).length
    : 0;
  const quoteNormCount = args.normalizeQuotes
    ? okRows.filter((r) => /[\u2018\u2019]/.test(String(r?.renderz_event_name || ''))).length
    : 0;
  const changingPlayers = updates.filter((u) => u.old_event !== u.new_event).length;

  console.log(`[renderz-apply] Loaded ${updates.length} validated player updates (skipped non-ok: ${skipped}, changing players: ${changingPlayers}, stripped disclaimers: ${strippedCount}, stripped promo sentences: ${promoStrippedCount}, normalized quotes: ${quoteNormCount})`);

  if (args.dryRun) {
    console.log('[renderz-apply] --dry-run enabled; no DB connection or writes performed.');
    return;
  }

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
    max: 1,
    connectionTimeoutMillis: 10_000
  });

  const client = await pool.connect();
  try {
    // 1. Read exact pre-update rows and save rollback backup before modifying anything.
    const beforeRes = await client.query(
      `
        SELECT id, player_id, rank, ovr, name, event
        FROM player_stats
        WHERE player_id = ANY($1::int[])
        ORDER BY player_id ASC, rank ASC
      `,
      [playerIds]
    );

    const expectedTotalRows = updates.length * args.expectedRanksPerPlayer;
    if (!args.allowVariableRanks && beforeRes.rows.length !== expectedTotalRows) {
      throw new Error(
        `Safety abort: expected ${expectedTotalRows} rows (${updates.length} players × ${args.expectedRanksPerPlayer} ranks), found ${beforeRes.rows.length}.`
      );
    }

    const expectedByPlayer = new Map(updates.map((u) => [u.player_id, u.new_event]));
    const expectedChangedRows = beforeRes.rows.filter(
      (row) => row.event !== expectedByPlayer.get(Number(row.player_id))
    ).length;

    await fs.mkdir(args.backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const ovrLabel = payload?.filter?.ovr ?? (payload?.filter?.minOvr !== undefined ? `${payload.filter.minOvr}-${payload.filter.maxOvr}` : 'custom');
    const backupPath = path.join(args.backupDir, `player_stats_event_backup_ovr-${ovrLabel}_${stamp}.json`);
    await fs.writeFile(
      backupPath,
      JSON.stringify(
        {
          created_at: new Date().toISOString(),
          table: 'player_stats',
          column: 'event',
          source_preview: args.input,
          row_count: beforeRes.rows.length,
          expected_changed_rows: expectedChangedRows,
          rows: beforeRes.rows
        },
        null,
        2
      ),
      'utf8'
    );
    console.log(`[renderz-apply] Rollback backup saved: ${backupPath} (${beforeRes.rows.length} rows; ${expectedChangedRows} rows will change)`);

    // 2. Transactional bulk update (only modifies rows whose event actually changes).
    await client.query('BEGIN');
    const updateRes = await client.query(
      `
        UPDATE player_stats AS ps
        SET event = v.new_event
        FROM unnest($1::int[], $2::text[]) AS v(player_id, new_event)
        WHERE ps.player_id = v.player_id
          AND ps.event IS DISTINCT FROM v.new_event
      `,
      [playerIds, newEvents]
    );

    if (updateRes.rowCount !== expectedChangedRows) {
      await client.query('ROLLBACK');
      throw new Error(
        `Transaction rolled back: updated ${updateRes.rowCount} rows, expected ${expectedChangedRows}.`
      );
    }

    await client.query('COMMIT');
    console.log(`[renderz-apply] COMMITTED: updated ${updateRes.rowCount} changed rows across ${updates.length} players (${beforeRes.rows.length} total rows).`);

    // 3. Post-commit verification.
    const distRes = await client.query(
      `
        SELECT event, COUNT(*)::int AS total_rows, COUNT(DISTINCT player_id)::int AS distinct_players
        FROM player_stats
        WHERE player_id = ANY($1::int[])
        GROUP BY event
        ORDER BY distinct_players DESC, event ASC
      `,
      [playerIds]
    );
    console.log(`[renderz-apply] Post-update distinct events: ${distRes.rows.length} (showing top 20):`);
    for (const row of distRes.rows.slice(0, 20)) {
      console.log(`  ${String(row.distinct_players).padStart(4)} players (${String(row.total_rows).padStart(4)} rows)  ${row.event}`);
    }

    const mismatchRes = await client.query(
      `
        SELECT COUNT(*)::int AS mismatched_rows
        FROM player_stats AS ps
        JOIN unnest($1::int[], $2::text[]) AS v(player_id, new_event)
          ON ps.player_id = v.player_id
        WHERE ps.event IS DISTINCT FROM v.new_event
      `,
      [playerIds, newEvents]
    );
    console.log(`[renderz-apply] Verification mismatched rows: ${mismatchRes.rows[0].mismatched_rows}`);
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore if no transaction active
    }
    throw err;
  } finally {
    client.release();
    await pool.end();
    if (tunnel?.exitCode === null) tunnel.kill();
  }
}

const isCliEntry =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  main().catch((err) => {
    console.error('[renderz-apply] FATAL:', err);
    process.exit(1);
  });
}
