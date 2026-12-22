import { openDraftPacks } from '../../../../src/lib/server/pack-opener/repository.mjs';
import {
  handlePackOpenerError,
  jsonError,
  jsonOk,
  parseJsonBody,
  requireAuthenticatedUser,
  requireIdempotencyKey
} from '../_shared/http.js';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  try {
    const auth = await requireAuthenticatedUser(request);
    if (auth.response) return auth.response;

    const idem = requireIdempotencyKey(request);
    if (idem.response) return idem.response;

    const parsed = await parseJsonBody(request);
    if (parsed.response) return parsed.response;

    const { eventId, count } = parsed.body;
    if (typeof eventId !== 'string' || !eventId.trim()) {
      return jsonError(400, 'INVALID_EVENT_ID', 'eventId is required.');
    }
    if (count !== 1 && count !== 10) {
      return jsonError(400, 'INVALID_COUNT', 'count must be 1 or 10.');
    }

    const result = await openDraftPacks({
      userId: auth.user.id,
      eventId: eventId.trim(),
      count,
      idempotencyKey: idem.key
    });
    return jsonOk(result);
  } catch (err) {
    return handlePackOpenerError(err, 'POST /open');
  }
}
