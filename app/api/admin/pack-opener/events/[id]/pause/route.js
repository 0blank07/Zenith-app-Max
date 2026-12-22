import { revalidatePath } from 'next/cache';
import { requirePackAdminApi } from '../../../../../../../src/lib/server/pack-opener/rbac.mjs';
import { setPackEventPauseState } from '../../../../../../../src/lib/server/pack-opener/repository.mjs';
import {
  handlePackOpenerError,
  jsonError,
  jsonOk,
  parseJsonBody,
  requireNonEmptyParam
} from '../../../../../pack-opener/_shared/http.js';

export const dynamic = 'force-dynamic';

const MAX_PAUSE_REASON_LENGTH = 500;

export async function POST(request, { params } = {}) {
  try {
    const auth = await requirePackAdminApi();
    if (auth.response) return auth.response;

    const idCheck = requireNonEmptyParam(params?.id, 'INVALID_EVENT_ID', 'Event id is required.');
    if (idCheck.response) return idCheck.response;

    const parsed = await parseJsonBody(request);
    if (parsed.response) return parsed.response;

    const { paused, reason } = parsed.body;
    if (typeof paused !== 'boolean') {
      return jsonError(400, 'INVALID_PAUSE_STATE', 'paused must be a boolean.');
    }

    if (reason !== undefined && reason !== null && typeof reason !== 'string') {
      return jsonError(400, 'INVALID_REASON', 'reason must be a string or null.');
    }
    if (typeof reason === 'string' && reason.trim().length > MAX_PAUSE_REASON_LENGTH) {
      return jsonError(
        400,
        'INVALID_REASON',
        `reason must be ${MAX_PAUSE_REASON_LENGTH} characters or fewer.`
      );
    }

    const result = await setPackEventPauseState({
      eventId: idCheck.value,
      paused,
      reason: typeof reason === 'string' ? reason.trim() || null : null,
      userId: auth.user.id
    });
    revalidatePath('/tools/pack-opener');
    return jsonOk(result);
  } catch (err) {
    return handlePackOpenerError(err, 'POST /admin/events/[id]/pause');
  }
}
