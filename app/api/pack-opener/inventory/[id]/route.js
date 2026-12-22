import { softDeleteInventoryItems } from '../../../../../src/lib/server/pack-opener/repository.mjs';
import {
  handlePackOpenerError,
  jsonOk,
  requireAuthenticatedUser,
  requireNonEmptyParam
} from '../../_shared/http.js';

export const dynamic = 'force-dynamic';

export async function DELETE(request, { params } = {}) {
  try {
    const auth = await requireAuthenticatedUser(request);
    if (auth.response) return auth.response;

    const idCheck = requireNonEmptyParam(params?.id, 'INVALID_ITEM_ID', 'Inventory item id is required.');
    if (idCheck.response) return idCheck.response;

    const result = await softDeleteInventoryItems({
      userId: auth.user.id,
      itemIds: [idCheck.value]
    });
    return jsonOk(result);
  } catch (err) {
    return handlePackOpenerError(err, 'DELETE /inventory/[id]');
  }
}
