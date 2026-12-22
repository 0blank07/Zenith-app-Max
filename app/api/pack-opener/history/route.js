import { getUserPackPullHistory } from '../../../../src/lib/server/pack-opener/repository.mjs';
import {
  getSearchParams,
  handlePackOpenerError,
  jsonError,
  jsonOk,
  requireAuthenticatedUser
} from '../_shared/http.js';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  try {
    const auth = await requireAuthenticatedUser(request);
    if (auth.response) return auth.response;

    const searchParams = getSearchParams(request);
    const rawLimit = searchParams.get('limit');
    let limit = 50;
    if (rawLimit !== null && rawLimit.trim() !== '') {
      if (!/^\d+$/.test(rawLimit.trim())) {
        return jsonError(400, 'INVALID_LIMIT', 'limit must be a positive integer.');
      }
      limit = Number(rawLimit.trim());
    }

    const cursor = searchParams.get('cursor') || null;
    const data = await getUserPackPullHistory(auth.user.id, { limit, cursor });
    return jsonOk(data);
  } catch (err) {
    return handlePackOpenerError(err, 'GET /history');
  }
}
