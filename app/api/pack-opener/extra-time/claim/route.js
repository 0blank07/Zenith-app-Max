import { claimExtraTimePick } from '../../../../../src/lib/server/pack-opener/repository.mjs';
import {
  handlePackOpenerError,
  jsonError,
  jsonOk,
  parseJsonBody,
  requireAuthenticatedUser,
  requireIdempotencyKey
} from '../../_shared/http.js';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  try {
    const auth = await requireAuthenticatedUser(request);
    if (auth.response) return auth.response;

    const idem = requireIdempotencyKey(request);
    if (idem.response) return idem.response;

    const parsed = await parseJsonBody(request);
    if (parsed.response) return parsed.response;

    const { pendingPickId, playerId } = parsed.body;
    if (typeof pendingPickId !== 'string' || !pendingPickId.trim()) {
      return jsonError(400, 'INVALID_PENDING_PICK_ID', 'pendingPickId is required.');
    }

    const normalizedPlayerId = (
      typeof playerId === 'string'
      || (typeof playerId === 'number' && Number.isSafeInteger(playerId))
    )
      ? String(playerId).trim()
      : '';
    if (!normalizedPlayerId) {
      return jsonError(400, 'INVALID_PLAYER_ID', 'playerId is required.');
    }

    const result = await claimExtraTimePick({
      userId: auth.user.id,
      pendingPickId: pendingPickId.trim(),
      playerId: normalizedPlayerId,
      idempotencyKey: idem.key
    });
    return jsonOk(result);
  } catch (err) {
    return handlePackOpenerError(err, 'POST /extra-time/claim');
  }
}
