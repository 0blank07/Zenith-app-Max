import { requirePackEditorApi } from '../../../../../../src/lib/server/pack-opener/rbac.mjs';
import { loadSourceEventPlayers } from '../../../../../../src/lib/server/pack-opener/source-events.mjs';
import {
  getSearchParams,
  handlePackOpenerError,
  jsonError,
  jsonOk
} from '../../../../pack-opener/_shared/http.js';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  try {
    const auth = await requirePackEditorApi();
    if (auth.response) return auth.response;

    const searchParams = getSearchParams(request);
    const eventNames = Array.from(
      new Set(
        searchParams
          .getAll('event')
          .map((value) => String(value || '').trim())
          .filter(Boolean)
      )
    );
    if (eventNames.length === 0) {
      return jsonError(400, 'INVALID_EVENT', 'At least one event query parameter is required.');
    }

    const eventSeriesKey = (searchParams.get('eventSeriesKey') || '').trim();
    const draftLetter = (searchParams.get('draftLetter') || '').trim();

    const data = await loadSourceEventPlayers({
      events: eventNames,
      eventSeriesKey,
      draftLetter
    });
    return jsonOk(data);
  } catch (err) {
    return handlePackOpenerError(err, 'GET /admin/source-events/players');
  }
}
