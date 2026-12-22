import { softDeleteInventoryItems } from '../../../../../src/lib/server/pack-opener/repository.mjs';
import {
  handlePackOpenerError,
  jsonError,
  jsonOk,
  parseJsonBody,
  requireAuthenticatedUser
} from '../../_shared/http.js';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  try {
    const auth = await requireAuthenticatedUser(request);
    if (auth.response) return auth.response;

    const parsed = await parseJsonBody(request);
    if (parsed.response) return parsed.response;

    if (!Array.isArray(parsed.body.itemIds) || parsed.body.itemIds.length === 0) {
      return jsonError(400, 'INVALID_ITEM_IDS', 'itemIds must be a non-empty array.');
    }

    const result = await softDeleteInventoryItems({
      userId: auth.user.id,
      itemIds: parsed.body.itemIds
    });
    return jsonOk(result);
  } catch (err) {
    return handlePackOpenerError(err, 'POST /inventory/batch-delete');
  }
}
