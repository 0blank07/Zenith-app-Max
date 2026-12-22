import { getActiveExtraTimePools } from '../../../../src/lib/server/pack-opener/repository.mjs';
import {
  PUBLIC_CACHE_HEADERS,
  handlePackOpenerError,
  jsonOk
} from '../_shared/http.js';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const data = await getActiveExtraTimePools();
    return jsonOk(data, 200, PUBLIC_CACHE_HEADERS);
  } catch (err) {
    return handlePackOpenerError(err, 'GET /extra-time');
  }
}
