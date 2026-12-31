import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import dotenv from 'dotenv';
import pg from 'pg';
import { pathToFileURL } from 'node:url';

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });

const DEFAULT_TUNNEL_PORT = 15444;

export function validateShardsPreviewPayload(payload) {
  if (!payload || !Array.isArray(payload.rows) || payload.rows.length === 0) {
    throw new Error('Shards preview payload has no rows.');
  }

  const seen = new Set();
  const updates = [];
  let skipped = 0;

  for (const row of payload.rows) {
    if (row?.status !== 'has_shards') {
      skipped += 1;
      continue;
    }

    const playerId = Number.parseInt(String(row.player_id || '').trim(), 10);
    if (!Number.isInteger(playerId) || playerId <= 0) {
      throw new Error(`Invalid player_id in shards preview: "${row?.player_id}".`);
    }
    if (seen.has(playerId)) {
      throw new Error(`Duplicate player_id in shards preview: ${playerId}.`);
    }
    seen.add(playerId);

    const buy = row.shards_buy === null || row.shards_buy === undefined ? null : Number(row.shards_buy);
    const sell = row.shards_sell === null || row.shards_sell === undefined ? null : Number(row.shards_sell);
    if (buy !== null && (!Number.isInteger(buy) || buy <= 0)) {
      throw new Error(`Invalid shards_buy for player ${playerId}: ${row.shards_buy}`);
    }
    if (sell !== null && (!Number.isInteger(sell) || sell <= 0)) {
      throw new Error(`Invalid shards_sell for player ${playerId}: ${row.shards_sell}`);
    }
    if (buy === null && sell === null) {
      skipped += 1;
      continue;
    }

    updates.push({ player_id: playerId, shards_buy: buy, shards_sell: sell });
  }

  return { updates, skipped };
}

function parseArgs(argv) {
  const args = {
    input: null,
    backupDir: null,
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
    if (!token.startsWith('--')) continue;
    const [rawKey, inlineVal] = token.split('=');
    const key = rawKey.slice(2);
    const val = inlineVal !== undefined ? inlineVal : argv[++i];
    if (val === undefined) continue;

    if (key === 'input') args.input = path.resolve(val);
    else if (key === 'backup-dir') args.backupDir = path.resolve(val);
    else if (key === 'tunnel-port') args.tunnelPort = Number.parseInt(val, 10);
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
  const payload = JSON.parse(await fs.readFile(args.input, 'utf8'));
  const { updates, skipped } = validateShardsPreviewPayload(payload);

  console.log(`[shards-apply] Validated ${updates.length} player shard updates (skipped without shards/errors: ${skipped}).`);
  if (args.dryRun) {
    console.log('[shards-apply] --dry-run enabled; no DB connection or writes performed.');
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
    // 1. Add nullable shards columns if not already present (safe, instant metadata-only op on PG 11+).
    await client.query(`
      ALTER TABLE player_stats
        ADD COLUMN IF NOT EXISTS shards_buy integer,
        ADD COLUMN IF NOT EXISTS shards_sell integer;
    `);
    console.log('[shards-apply] Ensured columns player_stats.shards_buy and player_stats.shards_sell exist.');

    const playerIds = updates.map((u) => u.player_id);
    const buys = updates.map((u) => u.shards_buy);
    const sells = updates.map((u) => u.shards_sell);

    // 2. Read pre-update state and save rollback backup JSON.
    const beforeRes = await client.query(
      `
        SELECT id, player_id, rank, ovr, name, shards_buy, shards_sell
        FROM player_stats
        WHERE player_id = ANY($1::int[])
        ORDER BY player_id ASC, rank ASC
      `,
      [playerIds]
    );

    const expectedMap = new Map(updates.map((u) => [u.player_id, u]));
    const expectedChangedRows = beforeRes.rows.filter((row) => {
      const target = expectedMap.get(Number(row.player_id));
      const curBuy = row.shards_buy === null || row.shards_buy === undefined ? null : Number(row.shards_buy);
      const curSell = row.shards_sell === null || row.shards_sell === undefined ? null : Number(row.shards_sell);
      return curBuy !== target.shards_buy || curSell !== target.shards_sell;
    }).length;

    await fs.mkdir(args.backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(args.backupDir, `player_stats_shards_backup_${stamp}.json`);
    await fs.writeFile(
      backupPath,
      JSON.stringify(
        {
          created_at: new Date().toISOString(),
          table: 'player_stats',
          columns: ['shards_buy', 'shards_sell'],
          row_count: beforeRes.rows.length,
          expected_changed_rows: expectedChangedRows,
          rows: beforeRes.rows
        },
        null,
        2
      ),
      'utf8'
    );
    console.log(`[shards-apply] Backup saved: ${backupPath} (${beforeRes.rows.length} rows; ${expectedChangedRows} rows will change)`);

    // 3. Transactional bulk update.
    await client.query('BEGIN');
    const updateRes = await client.query(
      `
        UPDATE player_stats AS ps
        SET shards_buy = v.shards_buy,
            shards_sell = v.shards_sell
        FROM unnest($1::int[], $2::int[], $3::int[]) AS v(player_id, shards_buy, shards_sell)
        WHERE ps.player_id = v.player_id
          AND (ps.shards_buy IS DISTINCT FROM v.shards_buy OR ps.shards_sell IS DISTINCT FROM v.shards_sell)
      `,
      [playerIds, buys, sells]
    );

    if (updateRes.rowCount !== expectedChangedRows) {
      await client.query('ROLLBACK');
      throw new Error(`Transaction rolled back: updated ${updateRes.rowCount}, expected ${expectedChangedRows}`);
    }

    await client.query('COMMIT');
    console.log(`[shards-apply] COMMITTED: updated ${updateRes.rowCount} rows across ${updates.length} players (${beforeRes.rows.length} total rows).`);

    // 4. Post-commit verification.
    const mismatchRes = await client.query(
      `
        SELECT COUNT(*)::int AS mismatched_rows
        FROM player_stats AS ps
        JOIN unnest($1::int[], $2::int[], $3::int[]) AS v(player_id, shards_buy, shards_sell)
          ON ps.player_id = v.player_id
        WHERE ps.shards_buy IS DISTINCT FROM v.shards_buy
           OR ps.shards_sell IS DISTINCT FROM v.shards_sell
      `,
      [playerIds, buys, sells]
    );
    console.log(`[shards-apply] Verification mismatched rows: ${mismatchRes.rows[0].mismatched_rows}`);

    const sampleRes = await client.query(
      `
        SELECT player_id, name, rank, ovr, is_untradable, shards_buy, shards_sell
        FROM player_stats
        WHERE player_id IN (30925103, 30925104, 30925120, 24053815, 24053816) AND rank = 0
        ORDER BY player_id
      `
    );
    console.log('[shards-apply] Spot-check:', sampleRes.rows);
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore if no active transaction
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
    console.error('[shards-apply] FATAL:', err);
    process.exit(1);
  });
}
