import { openExtraTimePick } from '../../../../../src/lib/server/pack-opener/repository.mjs';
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

    const poolType = typeof parsed.body.poolType === 'string'
      ? parsed.body.poolType.trim().toLowerCase()
      : '';
    if (poolType !== 'top50' && poolType !== 'top100') {
      return jsonError(400, 'INVALID_POOL_TYPE', 'poolType must be top50 or top100.');
    }

    const result = await openExtraTimePick({
      userId: auth.user.id,
      poolType,
      idempotencyKey: idem.key
    });
    return jsonOk(result);
  } catch (err) {
    return handlePackOpenerError(err, 'POST /extra-time/open');
  }
}
