import { listPublicPackEvents } from '../../../../src/lib/server/pack-opener/repository.mjs';
import {
  PUBLIC_CACHE_HEADERS,
  getSearchParams,
  handlePackOpenerError,
  jsonOk
} from '../_shared/http.js';

export async function GET(request) {
  try {
    const view = getSearchParams(request).get('view') || 'latest';
    const data = await listPublicPackEvents({ view });
    return jsonOk(data, 200, PUBLIC_CACHE_HEADERS);
  } catch (err) {
    return handlePackOpenerError(err, 'GET /events');
  }
}
