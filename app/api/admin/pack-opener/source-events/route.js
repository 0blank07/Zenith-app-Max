import { requirePackEditorApi } from '../../../../../src/lib/server/pack-opener/rbac.mjs';
import { listSourcePlayerEvents } from '../../../../../src/lib/server/pack-opener/source-events.mjs';
import {
  getSearchParams,
  handlePackOpenerError,
  jsonError,
  jsonOk
} from '../../../pack-opener/_shared/http.js';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  try {
    const auth = await requirePackEditorApi();
    if (auth.response) return auth.response;

    const searchParams = getSearchParams(request);
    const query = searchParams.get('query') ?? searchParams.get('q') ?? '';
    const rawLimit = searchParams.get('limit');
    let limit = 30;
    if (rawLimit !== null && rawLimit.trim() !== '') {
      if (!/^\d+$/.test(rawLimit.trim())) {
        return jsonError(400, 'INVALID_LIMIT', 'limit must be a positive integer.');
      }
      limit = Number(rawLimit.trim());
    }

    const events = await listSourcePlayerEvents({ query, limit });
    return jsonOk({ events });
  } catch (err) {
    return handlePackOpenerError(err, 'GET /admin/source-events');
  }
}
