import { revalidatePath } from 'next/cache';
import { requirePackEditorApi } from '../../../../../../../src/lib/server/pack-opener/rbac.mjs';
import { publishNewPackEventRevision } from '../../../../../../../src/lib/server/pack-opener/repository.mjs';
import {
  handlePackOpenerError,
  jsonOk,
  parseJsonBody,
  requireNonEmptyParam,
  validateGuaranteeBounds
} from '../../../../../pack-opener/_shared/http.js';

export const dynamic = 'force-dynamic';

export async function POST(request, { params } = {}) {
  try {
    const auth = await requirePackEditorApi();
    if (auth.response) return auth.response;

    const idCheck = requireNonEmptyParam(params?.id, 'INVALID_EVENT_ID', 'Event id is required.');
    if (idCheck.response) return idCheck.response;

    const parsed = await parseJsonBody(request);
    if (parsed.response) return parsed.response;

    const bounds = validateGuaranteeBounds(parsed.body);
    if (bounds.response) return bounds.response;

    const result = await publishNewPackEventRevision({
      eventId: idCheck.value,
      payload: parsed.body,
      pityMigrationPolicy: parsed.body.pityMigrationPolicy ?? parsed.body.pity_migration_policy,
      userId: auth.user.id
    });
    revalidatePath('/tools/pack-opener');
    return jsonOk(result);
  } catch (err) {
    return handlePackOpenerError(err, 'POST /admin/events/[id]/publish');
  }
}
