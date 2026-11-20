import pg from 'pg';
const { Client } = pg;
import dotenv from 'dotenv';
import path from 'path';

// Load .env.local first (overriding .env), then .env as fallback
const root = process.cwd();
dotenv.config({ path: path.resolve(root, '.env') });
dotenv.config({ path: path.resolve(root, '.env.local'), override: true });

function getClientConfig() {
  const connectionTimeoutMillis = 5000;

  if (process.env.DATABASE_URL) {
    try {
      const parsedUrl = new URL(process.env.DATABASE_URL);
      const requiresSsl = parsedUrl.searchParams.get('sslmode') === 'require';
      if (requiresSsl) {
        parsedUrl.searchParams.delete('sslmode');
      }
      return {
        connectionString: parsedUrl.toString(),
        connectionTimeoutMillis,
        ssl: requiresSsl ? { rejectUnauthorized: false } : undefined,
      };
    } catch {
      // Fall through to DB_CONFIG
    }
  }

  return {
    host: process.env.PG_HOST || '139.162.13.26',
    database: process.env.PG_DATABASE || 'zenith_data',
    user: process.env.PG_USER || 'zenith_bot',
    password: process.env.PG_PASSWORD || 'zenith6Z@',
    port: Number(process.env.PG_PORT || 5432),
    connectionTimeoutMillis,
  };
}

const CDN_BASE = 'https://images.zenithfcm.com';

async function fixDatabaseUrls() {
  console.log('----------------------------------------------------');
  console.log('[AUTO-FIX] Checking for renderz.app URLs in Database');
  console.log('----------------------------------------------------');

  const client = new Client(getClientConfig());
  try {
    await client.connect();

    // Prevent hanging if another process holds a table or row lock
    await client.query("SET lock_timeout = '5s'");
    await client.query("SET statement_timeout = '20s'");

    const updates = [
      { table: 'player_stats', col: 'player_image', isCsv: false },
      { table: 'player_stats', col: 'card_background', isCsv: false },
      { table: 'player_stats', col: 'nation_flag', isCsv: false },
      { table: 'player_stats', col: 'club_flag', isCsv: false },
      { table: 'player_stats', col: 'league_image', isCsv: false },
      { table: 'player_stats', col: 'skills', isCsv: true },
      { table: 'player_stats', col: 'traits', isCsv: true },
      { table: 'skills_catalog', col: 'skill_image', isCsv: false }
    ];

    let totalUpdated = 0;

    for (const { table, col, isCsv } of updates) {
      // Fast check with SELECT 1 first (acquires only AccessShareLock, does not lock tables)
      const checkResult = await client.query(
        `SELECT 1 FROM ${table} WHERE ${col} LIKE '%renderz.app%' LIMIT 1`
      );

      if (checkResult.rowCount === 0) {
        continue;
      }

      let sql = '';
      if (isCsv) {
        sql = `
          UPDATE ${table}
          SET ${col} = regexp_replace(
            ${col},
            'https://[^/]+/([^?,]+)\\?[^,]*',
            '${CDN_BASE}/\\1.png',
            'g'
          )
          WHERE ${col} LIKE '%renderz.app%'
        `;
      } else {
        sql = `
          UPDATE ${table}
          SET ${col} = '${CDN_BASE}/'
            || split_part(split_part(${col}, '/', 4), '?', 1)
            || '.png'
          WHERE ${col} LIKE '%renderz.app%'
        `;
      }

      const result = await client.query(sql);
      if (result.rowCount > 0) {
        console.log(`[FIXED] Updated ${result.rowCount} rows in ${table}.${col}`);
        totalUpdated += result.rowCount;
      }
    }

    if (totalUpdated > 0) {
      console.log(`[SUCCESS] Automatically fixed ${totalUpdated} broken image URLs in the database!`);
    } else {
      console.log('[SUCCESS] Database is clean. No broken image URLs found.');
    }
  } catch (err) {
    if (err.code === '55P03') {
      console.warn('[WARN] Database table is temporarily locked by another process. Skipping auto-fix so build can proceed.');
    } else {
      console.warn('[WARN] Database auto-fix check skipped:', err.message);
    }
  } finally {
    try {
      await client.end();
    } catch {}
    console.log('----------------------------------------------------');
  }
}

fixDatabaseUrls();

