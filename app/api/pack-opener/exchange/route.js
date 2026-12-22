import { executeExchange } from '../../../../src/lib/server/pack-opener/repository.mjs';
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

    const { targetEventId, recipe, itemIds } = parsed.body;
    if (typeof targetEventId !== 'string' || !targetEventId.trim()) {
      return jsonError(400, 'INVALID_EVENT_ID', 'targetEventId is required.');
    }
    if (typeof recipe !== 'string' || !recipe.trim()) {
      return jsonError(400, 'INVALID_RECIPE', 'recipe is required.');
    }
    if (!Array.isArray(itemIds) || itemIds.length === 0) {
      return jsonError(400, 'INVALID_ITEM_IDS', 'itemIds must be a non-empty array.');
    }

    const result = await executeExchange({
      userId: auth.user.id,
      targetEventId: targetEventId.trim(),
      recipe: recipe.trim(),
      itemIds,
      idempotencyKey: idem.key
    });
    return jsonOk(result);
  } catch (err) {
    return handlePackOpenerError(err, 'POST /exchange');
  }
}
