-- Migration 018: FC Mobile Pack Opener, Extra Time & Draft Simulator Schema
-- Safe, idempotent DDL for ZenithFCM (follows 017_oauth_auth_schema.sql conventions)

-- 1. Ensure required extension and timestamp trigger helper exist
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE OR REPLACE FUNCTION set_updated_at_timestamp()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- 2. Pack events (weekly drafts Draft A/B/C/D and Special events)
-- active_revision_id FK is attached below once pack_event_revisions exists.
CREATE TABLE IF NOT EXISTS pack_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  name text NOT NULL,
  source_player_event text,
  event_series_key text NOT NULL,
  draft_letter text NOT NULL DEFAULT 'SPECIAL' CHECK (draft_letter IN ('A', 'B', 'C', 'D', 'SPECIAL')),
  draft_type text NOT NULL DEFAULT 'standard',
  pity_group_id text NOT NULL,
  source text NOT NULL DEFAULT 'fc_mobile_event' CHECK (source IN ('fc_mobile_event', 'community', 'zenith_sim')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'upcoming', 'active', 'paused', 'archived')),
  pause_reason text,
  paused_at timestamptz,
  paused_by uuid REFERENCES users(id) ON DELETE SET NULL,
  active_revision_id uuid NULL,
  theme_gradient text,
  pack_image_url text,
  start_at timestamptz,
  expires_at timestamptz,
  sort_priority integer NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT pack_events_slug_unique UNIQUE (slug),
  CONSTRAINT pack_events_series_draft_unique UNIQUE (event_series_key, draft_letter),
  CONSTRAINT pack_events_dates_ck CHECK (expires_at IS NULL OR start_at IS NULL OR expires_at > start_at)
);

CREATE INDEX IF NOT EXISTS idx_pack_events_status_window
  ON pack_events (status, start_at, expires_at);

CREATE INDEX IF NOT EXISTS idx_pack_events_series_key
  ON pack_events (event_series_key);

CREATE INDEX IF NOT EXISTS idx_pack_events_pity_group
  ON pack_events (pity_group_id);

CREATE INDEX IF NOT EXISTS idx_pack_events_sort_priority
  ON pack_events (sort_priority DESC, start_at DESC);

DROP TRIGGER IF EXISTS pack_events_set_updated_at ON pack_events;
CREATE TRIGGER pack_events_set_updated_at
  BEFORE UPDATE ON pack_events
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at_timestamp();

-- 3. Immutable published revisions for pack events
CREATE TABLE IF NOT EXISTS pack_event_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES pack_events(id) ON DELETE CASCADE,
  revision_number integer NOT NULL CHECK (revision_number >= 1),
  prob_a_ppm integer NOT NULL CHECK (prob_a_ppm >= 0 AND prob_a_ppm <= 1000000),
  prob_b_ppm integer NOT NULL CHECK (prob_b_ppm >= 0 AND prob_b_ppm <= 1000000),
  prob_c_ppm integer NOT NULL CHECK (prob_c_ppm >= 0 AND prob_c_ppm <= 1000000),
  guarantee_a integer NOT NULL DEFAULT 70 CHECK (guarantee_a >= 1),
  guarantee_b integer NOT NULL DEFAULT 10 CHECK (guarantee_b >= 1),
  ovr_decay_a numeric(6,4) NOT NULL DEFAULT 0.5000 CHECK (ovr_decay_a > 0 AND ovr_decay_a < 1),
  ovr_decay_b numeric(6,4) NOT NULL DEFAULT 0.5000 CHECK (ovr_decay_b > 0 AND ovr_decay_b < 1),
  ovr_decay_c numeric(6,4) NOT NULL DEFAULT 0.5000 CHECK (ovr_decay_c > 0 AND ovr_decay_c < 1),
  tradable_chance_ppm integer NOT NULL DEFAULT 0 CHECK (tradable_chance_ppm >= 0 AND tradable_chance_ppm <= 1000000),
  bonus_coins bigint NOT NULL DEFAULT 0 CHECK (bonus_coins >= 0),
  pity_migration_policy text NOT NULL DEFAULT 'preserve_clamped' CHECK (pity_migration_policy IN ('preserve_clamped', 'reset_to_new_guarantee')),
  effective_prob_a_ppm integer NOT NULL CHECK (effective_prob_a_ppm >= 0 AND effective_prob_a_ppm <= 1000000),
  effective_prob_b_ppm integer NOT NULL CHECK (effective_prob_b_ppm >= 0 AND effective_prob_b_ppm <= 1000000),
  effective_prob_c_ppm integer NOT NULL CHECK (effective_prob_c_ppm >= 0 AND effective_prob_c_ppm <= 1000000),
  published_by uuid REFERENCES users(id) ON DELETE SET NULL,
  published_at timestamptz NOT NULL DEFAULT NOW(),
  created_at timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT pack_event_revisions_event_rev_unique UNIQUE (event_id, revision_number),
  CONSTRAINT pack_event_revisions_prob_sum_ck CHECK (prob_a_ppm + prob_b_ppm + prob_c_ppm = 1000000),
  CONSTRAINT pack_event_revisions_eff_prob_sum_ck CHECK (effective_prob_a_ppm + effective_prob_b_ppm + effective_prob_c_ppm = 1000000)
);

CREATE INDEX IF NOT EXISTS idx_pack_event_revisions_event_id
  ON pack_event_revisions (event_id, revision_number DESC);

-- Guard circular FK pack_events.active_revision_id -> pack_event_revisions.id
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_pack_events_active_revision'
  ) THEN
    ALTER TABLE pack_events
      ADD CONSTRAINT fk_pack_events_active_revision
      FOREIGN KEY (active_revision_id)
      REFERENCES pack_event_revisions(id)
      ON DELETE SET NULL;
  END IF;
END $$;

-- 4. Players assigned to each immutable pack event revision (weight_ppm is single source of truth)
CREATE TABLE IF NOT EXISTS pack_event_revision_players (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_id uuid NOT NULL REFERENCES pack_event_revisions(id) ON DELETE CASCADE,
  player_id text NOT NULL,
  pool text NOT NULL CHECK (pool IN ('A', 'B', 'C')),
  ovr integer NOT NULL CHECK (ovr > 0),
  position text NOT NULL DEFAULT '',
  is_max_ovr boolean NOT NULL DEFAULT FALSE,
  weight_ppm integer NOT NULL CHECK (weight_ppm > 0),
  card_snapshot_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT pack_event_revision_players_unique UNIQUE (revision_id, player_id, pool)
);

CREATE INDEX IF NOT EXISTS idx_pack_event_revision_players_pool_ovr
  ON pack_event_revision_players (revision_id, pool, ovr DESC);

-- 5. Extra Time immutable pool revisions (Top 50 & Top 100)
CREATE TABLE IF NOT EXISTS extra_time_pool_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pool_type text NOT NULL CHECK (pool_type IN ('top50', 'top100')),
  revision_number integer NOT NULL CHECK (revision_number >= 1),
  pool_size integer NOT NULL CHECK (pool_size IN (50, 100)),
  cost_vouchers integer NOT NULL CHECK (cost_vouchers > 0),
  daily_limit integer NOT NULL CHECK (daily_limit >= 1),
  ovr_decay numeric(6,4) NOT NULL DEFAULT 0.5000 CHECK (ovr_decay > 0 AND ovr_decay < 1),
  is_active boolean NOT NULL DEFAULT TRUE,
  published_by uuid REFERENCES users(id) ON DELETE SET NULL,
  published_at timestamptz NOT NULL DEFAULT NOW(),
  created_at timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT extra_time_pool_revisions_type_rev_unique UNIQUE (pool_type, revision_number),
  CONSTRAINT extra_time_pool_revisions_type_size_ck CHECK (
    (pool_type = 'top50' AND pool_size = 50)
    OR (pool_type = 'top100' AND pool_size = 100)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_extra_time_pool_revisions_active_unique
  ON extra_time_pool_revisions (pool_type)
  WHERE is_active = TRUE;

-- 6. Players in each immutable Extra Time pool revision
CREATE TABLE IF NOT EXISTS extra_time_pool_revision_players (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pool_revision_id uuid NOT NULL REFERENCES extra_time_pool_revisions(id) ON DELETE CASCADE,
  player_id text NOT NULL,
  rank_order integer NOT NULL CHECK (rank_order >= 1),
  ovr integer NOT NULL CHECK (ovr > 0),
  position text NOT NULL DEFAULT '',
  weight_ppm integer NOT NULL CHECK (weight_ppm > 0),
  card_snapshot_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT extra_time_pool_revision_players_unique UNIQUE (pool_revision_id, player_id)
);

CREATE INDEX IF NOT EXISTS idx_extra_time_pool_revision_players_rank
  ON extra_time_pool_revision_players (pool_revision_id, ovr DESC, rank_order ASC);

-- 7. User voucher wallets & O(1) lifetime luck aggregates
CREATE TABLE IF NOT EXISTS pack_user_wallets (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  daily_grant integer NOT NULL DEFAULT 70 CHECK (daily_grant >= 0),
  max_vouchers integer NOT NULL DEFAULT 650 CHECK (max_vouchers >= 1),
  welcome_bonus_claimed boolean NOT NULL DEFAULT FALSE,
  vouchers_remaining integer NOT NULL DEFAULT 0,
  last_grant_date_utc date,
  pick_reset_date_utc date,
  top50_used_today integer NOT NULL DEFAULT 0 CHECK (top50_used_today >= 0),
  top100_used_today integer NOT NULL DEFAULT 0 CHECK (top100_used_today >= 0),
  guest_migrated_at timestamptz,
  total_pulls integer NOT NULL DEFAULT 0 CHECK (total_pulls >= 0),
  total_vouchers_spent integer NOT NULL DEFAULT 0 CHECK (total_vouchers_spent >= 0),
  top50_openings integer NOT NULL DEFAULT 0 CHECK (top50_openings >= 0),
  top100_openings integer NOT NULL DEFAULT 0 CHECK (top100_openings >= 0),
  pool_a_hits integer NOT NULL DEFAULT 0 CHECK (pool_a_hits >= 0),
  pool_b_hits integer NOT NULL DEFAULT 0 CHECK (pool_b_hits >= 0),
  pool_c_hits integer NOT NULL DEFAULT 0 CHECK (pool_c_hits >= 0),
  total_duplicates_received integer NOT NULL DEFAULT 0 CHECK (total_duplicates_received >= 0),
  best_ovr integer NOT NULL DEFAULT 0 CHECK (best_ovr >= 0),
  best_ovr_snapshot jsonb,
  rarest_base_odds_ppm integer CHECK (
    rarest_base_odds_ppm IS NULL
    OR (rarest_base_odds_ppm >= 0 AND rarest_base_odds_ppm <= 1000000)
  ),
  rarest_pull_snapshot jsonb,
  best_10x_score bigint,
  best_10x_opening_json jsonb,
  sum_pulls_to_a integer NOT NULL DEFAULT 0 CHECK (sum_pulls_to_a >= 0),
  a_cycles_completed integer NOT NULL DEFAULT 0 CHECK (a_cycles_completed >= 0),
  created_at timestamptz NOT NULL DEFAULT NOW(),
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT pack_user_wallets_vouchers_bounds_ck CHECK (vouchers_remaining >= 0 AND vouchers_remaining <= max_vouchers)
);

DROP TRIGGER IF EXISTS pack_user_wallets_set_updated_at ON pack_user_wallets;
CREATE TRIGGER pack_user_wallets_set_updated_at
  BEFORE UPDATE ON pack_user_wallets
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at_timestamp();

-- 8. Per-user pity state keyed by pity_group_id
CREATE TABLE IF NOT EXISTS pack_user_pity (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pity_group_id text NOT NULL,
  pity_a_left integer NOT NULL CHECK (pity_a_left >= 1),
  pity_b_left integer NOT NULL CHECK (pity_b_left >= 1),
  pulls_since_last_a integer NOT NULL DEFAULT 0 CHECK (pulls_since_last_a >= 0),
  total_group_pulls integer NOT NULL DEFAULT 0 CHECK (total_group_pulls >= 0),
  created_at timestamptz NOT NULL DEFAULT NOW(),
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, pity_group_id)
);

DROP TRIGGER IF EXISTS pack_user_pity_set_updated_at ON pack_user_pity;
CREATE TRIGGER pack_user_pity_set_updated_at
  BEFORE UPDATE ON pack_user_pity
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at_timestamp();

-- 9. Resumable Extra Time pending picks (at most one unclaimed pick per user & pool type)
CREATE TABLE IF NOT EXISTS pack_pending_picks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pool_type text NOT NULL CHECK (pool_type IN ('top50', 'top100')),
  pool_revision_id uuid NOT NULL REFERENCES extra_time_pool_revisions(id) ON DELETE RESTRICT,
  choices_json jsonb NOT NULL,
  claimed_player_id text,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT pack_pending_picks_claimed_ck CHECK (
    (claimed_at IS NULL AND claimed_player_id IS NULL)
    OR (claimed_at IS NOT NULL AND claimed_player_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pack_pending_picks_unclaimed_unique
  ON pack_pending_picks (user_id, pool_type)
  WHERE claimed_at IS NULL;

DROP TRIGGER IF EXISTS pack_pending_picks_set_updated_at ON pack_pending_picks;
CREATE TRIGGER pack_pending_picks_set_updated_at
  BEFORE UPDATE ON pack_pending_picks
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at_timestamp();

-- 10. User collection inventory (capped at 250 active rows in application transactions)
CREATE TABLE IF NOT EXISTS pack_inventory_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_event_id uuid REFERENCES pack_events(id) ON DELETE SET NULL,
  source_revision_id uuid REFERENCES pack_event_revisions(id) ON DELETE SET NULL,
  source_label text NOT NULL DEFAULT '',
  player_id text NOT NULL,
  pool text NOT NULL CHECK (pool IN ('A', 'B', 'C', 'MAX', 'ET')),
  ovr integer NOT NULL CHECK (ovr > 0),
  position text NOT NULL DEFAULT '',
  is_tradable boolean NOT NULL DEFAULT FALSE,
  acquired_via text NOT NULL DEFAULT 'draft' CHECK (
    acquired_via IN (
      'draft',
      'draft_1x',
      'draft_10x',
      'extra_time_top50',
      'extra_time_top100',
      'exchange',
      'exchange_pool_b',
      'exchange_pool_a',
      'exchange_max_ovr',
      'guest_import'
    )
  ),
  card_snapshot_json jsonb NOT NULL,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pack_inventory_items_active_user_created
  ON pack_inventory_items (user_id, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_pack_inventory_items_active_user_player
  ON pack_inventory_items (user_id, player_id)
  WHERE deleted_at IS NULL;

-- 11. Append-only pull history across drafts, exchanges, and claimed Extra Time picks
CREATE TABLE IF NOT EXISTS pack_pull_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id uuid REFERENCES pack_events(id) ON DELETE SET NULL,
  event_revision_id uuid REFERENCES pack_event_revisions(id) ON DELETE SET NULL,
  pool_revision_id uuid REFERENCES extra_time_pool_revisions(id) ON DELETE SET NULL,
  batch_id uuid,
  slot_index integer NOT NULL DEFAULT 1 CHECK (slot_index >= 1),
  player_id text NOT NULL,
  pool text NOT NULL CHECK (pool IN ('A', 'B', 'C', 'MAX', 'ET')),
  ovr integer NOT NULL CHECK (ovr > 0),
  is_tradable boolean NOT NULL DEFAULT FALSE,
  trigger_reason text NOT NULL DEFAULT 'random',
  is_duplicate boolean NOT NULL DEFAULT FALSE,
  base_odds_ppm integer CHECK (
    base_odds_ppm IS NULL
    OR (base_odds_ppm >= 0 AND base_odds_ppm <= 1000000)
  ),
  effective_odds_ppm integer CHECK (
    effective_odds_ppm IS NULL
    OR (effective_odds_ppm >= 0 AND effective_odds_ppm <= 1000000)
  ),
  acquired_via text NOT NULL DEFAULT 'draft' CHECK (
    acquired_via IN (
      'draft',
      'draft_1x',
      'draft_10x',
      'extra_time_top50',
      'extra_time_top100',
      'exchange',
      'exchange_pool_b',
      'exchange_pool_a',
      'exchange_max_ovr',
      'guest_import'
    )
  ),
  card_snapshot_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pack_pull_history_user_player
  ON pack_pull_history (user_id, player_id);

CREATE INDEX IF NOT EXISTS idx_pack_pull_history_user_created
  ON pack_pull_history (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pack_pull_history_batch
  ON pack_pull_history (batch_id)
  WHERE batch_id IS NOT NULL;

-- 12. Idempotency ledger protecting mutating endpoints against duplicate or mutated retries
CREATE TABLE IF NOT EXISTS pack_idempotency_ledger (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) >= 1 AND char_length(idempotency_key) <= 255),
  action text NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  response_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_pack_idempotency_ledger_created_at
  ON pack_idempotency_ledger (created_at);
