import { register } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

register('./auth-test-loader.mjs', import.meta.url);

const SCHEMA_PATH = resolve(process.cwd(), 'scripts/db/018_pack_opener_schema.sql');
const RBAC_PATH = resolve(process.cwd(), 'src/lib/server/pack-opener/rbac.mjs');

const REQUIRED_TABLES = [
  'pack_events',
  'pack_event_revisions',
  'pack_event_revision_players',
  'extra_time_pool_revisions',
  'extra_time_pool_revision_players',
  'pack_user_wallets',
  'pack_user_pity',
  'pack_pending_picks',
  'pack_inventory_items',
  'pack_pull_history',
  'pack_idempotency_ledger'
];

const REQUIRED_WALLET_AGGREGATE_COLUMNS = [
  'total_pulls',
  'total_vouchers_spent',
  'top50_openings',
  'top100_openings',
  'pool_a_hits',
  'pool_b_hits',
  'pool_c_hits',
  'total_duplicates_received',
  'best_ovr',
  'best_ovr_snapshot',
  'rarest_base_odds_ppm',
  'rarest_pull_snapshot',
  'best_10x_score',
  'best_10x_opening_json',
  'sum_pulls_to_a',
  'a_cycles_completed'
];

describe('018_pack_opener_schema.sql contract', () => {
  it('defines extension, timestamp trigger function, and all 11 idempotent tables', async () => {
    const sql = await readFile(SCHEMA_PATH, 'utf8');

    assert.match(sql, /CREATE EXTENSION IF NOT EXISTS pgcrypto;/i);
    assert.match(sql, /CREATE OR REPLACE FUNCTION set_updated_at_timestamp\(\)/i);

    for (const table of REQUIRED_TABLES) {
      const pattern = new RegExp(`CREATE TABLE IF NOT EXISTS\\s+${table}\\s*\\(`, 'i');
      assert.match(sql, pattern, `Missing CREATE TABLE IF NOT EXISTS for ${table}`);
    }
  });

  it('enforces all required constraints, partial unique indexes, and circular FK guard', async () => {
    const sql = await readFile(SCHEMA_PATH, 'utf8');

    assert.match(sql, /UNIQUE\s*\(\s*event_series_key\s*,\s*draft_letter\s*\)/i);
    assert.match(sql, /CHECK\s*\(\s*prob_a_ppm\s*\+\s*prob_b_ppm\s*\+\s*prob_c_ppm\s*=\s*1000000\s*\)/i);
    assert.match(sql, /CHECK\s*\(\s*effective_prob_a_ppm\s*\+\s*effective_prob_b_ppm\s*\+\s*effective_prob_c_ppm\s*=\s*1000000\s*\)/i);
    assert.match(sql, /CHECK\s*\(\s*vouchers_remaining\s*>=\s*0\s+AND\s+vouchers_remaining\s*<=\s*max_vouchers\s*\)/i);
    assert.match(
      sql,
      /CREATE UNIQUE INDEX IF NOT EXISTS[\s\S]+?ON\s+pack_pending_picks\s*\(\s*user_id\s*,\s*pool_type\s*\)\s*WHERE\s+claimed_at\s+IS\s+NULL/i
    );
    assert.match(sql, /fk_pack_events_active_revision/i);
    assert.match(sql, /SELECT 1 FROM pg_constraint WHERE conname = 'fk_pack_events_active_revision'/i);
    assert.match(sql, /request_hash/i);
    assert.doesNotMatch(sql, /display_odds_pct/i);
  });

  it('includes PRD v3.1 columns across events, revisions, inventory, history, and wallets', async () => {
    const sql = await readFile(SCHEMA_PATH, 'utf8');

    for (const col of [
      'source_player_event',
      'event_series_key',
      'draft_letter',
      'draft_type',
      'pity_group_id',
      'pause_reason',
      'paused_at',
      'paused_by',
      'ovr_decay_a',
      'ovr_decay_b',
      'ovr_decay_c',
      'pity_migration_policy',
      'effective_prob_a_ppm',
      'effective_prob_b_ppm',
      'effective_prob_c_ppm',
      'source_label',
      'is_duplicate',
      'welcome_bonus_claimed',
      'last_grant_date_utc',
      'pick_reset_date_utc',
      'top50_used_today',
      'top100_used_today',
      'guest_migrated_at',
      ...REQUIRED_WALLET_AGGREGATE_COLUMNS
    ]) {
      assert.match(sql, new RegExp(`\\b${col}\\b`), `Missing column ${col}`);
    }

    assert.match(sql, /'preserve_clamped'/);
    assert.match(sql, /'reset_to_new_guarantee'/);
    assert.match(
      sql,
      /draft_letter\s+text\s+NOT\s+NULL\s+DEFAULT\s+'SPECIAL'\s+CHECK\s*\(\s*draft_letter\s+IN\s*\(\s*'A'\s*,\s*'B'\s*,\s*'C'\s*,\s*'D'\s*,\s*'SPECIAL'\s*\)\s*\)/i
    );
    assert.match(sql, /best_10x_score\s+bigint/i);
  });
});

describe('pack-opener rbac module contract', () => {
  it('exports API-safe guards and never calls requireBlogSessionUser', async () => {
    const source = await readFile(RBAC_PATH, 'utf8');
    assert.doesNotMatch(source, /requireBlogSessionUser/);
    assert.doesNotMatch(source, /next\/navigation/);

    const rbac = await import('../src/lib/server/pack-opener/rbac.mjs');
    assert.equal(typeof rbac.requirePackEditorApi, 'function');
    assert.equal(typeof rbac.requirePackAdminApi, 'function');
  });
});

describe('buildCardSnapshot', () => {
  it('produces the exact normalized 18-field immutable card snapshot', async () => {
    const { buildCardSnapshot } = await import('../src/lib/server/pack-opener/card-snapshot.mjs');

    const snapshot = buildCardSnapshot({
      player_id: '24045504',
      name: 'Messi',
      ovr: 109,
      position: 'RW',
      alternate_position: 'ST',
      event_name: 'TOTY',
      nation_region: '52',
      team: '112893',
      league: '39',
      card_background: 'https://cdn.example.com/bg.png',
      player_image: 'https://cdn.example.com/messi.png',
      nation_flag: 'https://cdn.example.com/arg.png',
      club_flag: 'https://cdn.example.com/miami.png',
      league_image: 'https://cdn.example.com/mls.png',
      color_rating: '#FFD700',
      color_position: '#FFFFFF',
      color_name: '#FFFFFF',
      is_untradable: true,
      extra_field_ignored: 'should-not-appear'
    });

    assert.deepEqual(Object.keys(snapshot).sort(), [
      'alternatePosition',
      'cardBackground',
      'club',
      'clubFlag',
      'colorName',
      'colorPosition',
      'colorRating',
      'eventName',
      'isUntradable',
      'league',
      'leagueImage',
      'name',
      'nation',
      'nationFlag',
      'ovr',
      'playerId',
      'playerImage',
      'position'
    ]);

    assert.equal(snapshot.playerId, '24045504');
    assert.equal(snapshot.name, 'Messi');
    assert.equal(snapshot.ovr, 109);
    assert.equal(snapshot.position, 'RW');
    assert.equal(snapshot.alternatePosition, 'ST');
    assert.equal(snapshot.eventName, 'TOTY');
    assert.equal(snapshot.nation, 'Argentina');
    assert.equal(snapshot.club, 'Inter Miami CF');
    assert.equal(snapshot.league, 'Major League Soccer');
    assert.equal(snapshot.cardBackground, 'https://cdn.example.com/bg.png');
    assert.equal(snapshot.playerImage, 'https://cdn.example.com/messi.png');
    assert.equal(snapshot.nationFlag, 'https://cdn.example.com/arg.png');
    assert.equal(snapshot.clubFlag, 'https://cdn.example.com/miami.png');
    assert.equal(snapshot.leagueImage, 'https://cdn.example.com/mls.png');
    assert.equal(snapshot.colorRating, '#FFD700');
    assert.equal(snapshot.colorPosition, '#FFFFFF');
    assert.equal(snapshot.colorName, '#FFFFFF');
    assert.equal(snapshot.isUntradable, true);
    assert.equal('extra_field_ignored' in snapshot, false);
  });
});
