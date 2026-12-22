import { normalizePlayerStableRecord } from '../player-seo-contract.mjs';

/**
 * Build a normalized, frozen 18-field immutable card snapshot for DB storage
 * using the repository's canonical normalizePlayerStableRecord helper.
 */
export function buildCardSnapshot(playerRow) {
  const source = playerRow && typeof playerRow === 'object' ? playerRow : {};
  const fallbackPlayerId = source.player_id ?? source.playerid ?? source.playerId ?? source.id ?? '';
  const normalized = normalizePlayerStableRecord(source, fallbackPlayerId);

  return Object.freeze({
    playerId: normalized.playerId,
    name: normalized.name,
    ovr: Number.isFinite(normalized.ovr) ? normalized.ovr : 0,
    position: normalized.position,
    alternatePosition: normalized.alternatePosition,
    eventName: normalized.eventName,
    nation: normalized.nation,
    club: normalized.club,
    league: normalized.league,
    cardBackground: normalized.cardBackground,
    playerImage: normalized.playerImage,
    nationFlag: normalized.nationFlag,
    clubFlag: normalized.clubFlag,
    leagueImage: normalized.leagueImage,
    colorRating: normalized.colorRating,
    colorPosition: normalized.colorPosition,
    colorName: normalized.colorName,
    isUntradable: Boolean(normalized.isUntradable)
  });
}
