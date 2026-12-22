import { revalidatePath } from 'next/cache';
import { requirePackEditorApi } from '../../../../../../src/lib/server/pack-opener/rbac.mjs';
import { refreshExtraTimePoolRevision } from '../../../../../../src/lib/server/pack-opener/repository.mjs';
import {
  handlePackOpenerError,
  jsonError,
  jsonOk,
  parseJsonBody
} from '../../../../pack-opener/_shared/http.js';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  try {
    const auth = await requirePackEditorApi();
    if (auth.response) return auth.response;

    const parsed = await parseJsonBody(request);
    if (parsed.response) return parsed.response;

    const poolType = typeof parsed.body.poolType === 'string'
      ? parsed.body.poolType.trim().toLowerCase()
      : '';
    if (poolType !== 'top50' && poolType !== 'top100') {
      return jsonError(400, 'INVALID_POOL_TYPE', 'poolType must be top50 or top100.');
    }

    let decay;
    if (parsed.body.decay !== undefined && parsed.body.decay !== null) {
      decay = Number(parsed.body.decay);
      if (typeof parsed.body.decay !== 'number' || !Number.isFinite(decay) || decay <= 0 || decay >= 1) {
        return jsonError(400, 'INVALID_DECAY', 'decay must be a number strictly between 0 and 1.');
      }
    }

    const result = await refreshExtraTimePoolRevision({
      poolType,
      decay,
      userId: auth.user.id
    });
    revalidatePath('/tools/pack-opener');
    return jsonOk(result);
  } catch (err) {
    return handlePackOpenerError(err, 'POST /admin/extra-time/refresh');
  }
}
