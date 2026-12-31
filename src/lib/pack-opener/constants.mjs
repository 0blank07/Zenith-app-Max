export const PPM_SCALE = 1_000_000;

export const WELCOME_VOUCHERS = 250;
export const DAILY_VOUCHER_GRANT = 70;
export const MAX_VOUCHERS = 650;
export const MAX_INVENTORY_ITEMS = 500;

export const DEFAULT_PROBS_PPM = Object.freeze({
  A: 15_000,
  B: 180_000,
  C: 805_000
});
export const DEFAULT_GUARANTEE_A = 70;
export const DEFAULT_GUARANTEE_B = 10;

export const EXTRA_TIME_CONFIG = Object.freeze({
  top50: Object.freeze({
    poolType: 'top50',
    poolSize: 50,
    costVouchers: 240,
    dailyLimit: 1,
    pickCount: 4,
    defaultDecay: 0.5
  }),
  top100: Object.freeze({
    poolType: 'top100',
    poolSize: 100,
    costVouchers: 120,
    dailyLimit: 2,
    pickCount: 4,
    defaultDecay: 0.5
  })
});

export const POSITION_GROUP_PRIORITY = Object.freeze({
  forward: 4,
  defender: 3,
  midfielder: 2,
  goalkeeper: 1
});

const FORWARD_POSITIONS = new Set(['ST', 'CF', 'LW', 'RW', 'LF', 'RF']);
const DEFENDER_POSITIONS = new Set(['CB', 'LB', 'RB', 'LWB', 'RWB']);
const MIDFIELDER_POSITIONS = new Set(['CAM', 'CM', 'CDM', 'LM', 'RM']);
const GOALKEEPER_POSITIONS = new Set(['GK']);

const SOURCE_BADGE_META = Object.freeze({
  fc_mobile_event: Object.freeze({ key: 'fc_mobile_event', label: 'FC Mobile Event' }),
  community: Object.freeze({ key: 'community', label: 'Community Draft' }),
  zenith_sim: Object.freeze({ key: 'zenith_sim', label: 'ZenithFCM Simulation' })
});

const FIXED_SOURCE_LABELS = Object.freeze({
  extra_time_top50: 'Extra Time Top 50',
  extra_time_top100: 'Extra Time Top 100',
  exchange_pool_b: 'Exchange · Pool B',
  exchange_pool_a: 'Exchange · Pool A',
  exchange_max_ovr: 'Exchange · Max OVR'
});

function normalizeText(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

export function getPositionGroup(position) {
  const normalized = normalizeText(position).toUpperCase();
  if (FORWARD_POSITIONS.has(normalized)) return 'forward';
  if (DEFENDER_POSITIONS.has(normalized)) return 'defender';
  if (MIDFIELDER_POSITIONS.has(normalized)) return 'midfielder';
  if (GOALKEEPER_POSITIONS.has(normalized)) return 'goalkeeper';
  return 'midfielder';
}

export function getPositionGroupPriority(position) {
  const group = getPositionGroup(position);
  return POSITION_GROUP_PRIORITY[group];
}

export function getSourceBadgeMeta(source) {
  const key = normalizeText(source).toLowerCase();
  return SOURCE_BADGE_META[key] || SOURCE_BADGE_META.zenith_sim;
}

export function formatCardSourceLabel({ acquiredVia, eventName, draftLetter } = {}) {
  const via = normalizeText(acquiredVia).toLowerCase();
  if (Object.hasOwn(FIXED_SOURCE_LABELS, via)) {
    return FIXED_SOURCE_LABELS[via];
  }

  const name = normalizeText(eventName);
  const letter = normalizeText(draftLetter).toUpperCase();

  if (letter === 'SPECIAL') {
    return name ? `${name} Special` : 'Special Draft';
  }
  if (letter === 'A' || letter === 'B' || letter === 'C' || letter === 'D') {
    return name ? `${name} Draft ${letter}` : `Draft ${letter}`;
  }
  if (name) {
    return letter ? `${name} ${letter}` : name;
  }
  if (via === 'exchange') {
    return 'Exchange';
  }
  return SOURCE_BADGE_META.zenith_sim.label;
}

/**
 * Canonical card identity ignoring tradable/untradable split so twin DB rows
 * (same player name, OVR, and event) collapse into a single card.
 */
export function buildCardIdentityKey(card) {
  const snapshot = card?.cardSnapshot && typeof card.cardSnapshot === 'object' ? card.cardSnapshot : null;
  const rawName = card?.name ?? snapshot?.name ?? '';
  const name = String(rawName)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  const ovr = Number(card?.ovr ?? snapshot?.ovr ?? 0);
  const event = String(card?.eventName ?? card?.event ?? snapshot?.eventName ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!name || !(ovr > 0)) return '';
  return `${name}|${ovr}|${event}`;
}

export const SOURCE_EVENT_DELIMITER = ' | ';

/**
 * Parse one or more player_stats event names from either an array (repeated query params)
 * or a serialized `source_player_event` string joined with SOURCE_EVENT_DELIMITER.
 */
export function parseSourceEventNames(input) {
  const rawList = Array.isArray(input)
    ? input
    : (typeof input === 'string' ? input.split('|') : []);
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const trimmed = normalizeText(item);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Serialize selected source event names for storage in pack_events.source_player_event.
 */
export function formatSourceEventNames(events) {
  const list = parseSourceEventNames(events);
  if (list.length === 0) return null;
  return list.join(SOURCE_EVENT_DELIMITER);
}
