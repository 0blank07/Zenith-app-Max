import { revalidatePath } from 'next/cache';
import { requirePackEditorApi } from '../../../../../src/lib/server/pack-opener/rbac.mjs';
import {
  createPackEventWithRevision,
  listAdminPackEvents
} from '../../../../../src/lib/server/pack-opener/repository.mjs';
import {
  handlePackOpenerError,
  jsonOk,
  parseJsonBody,
  validateGuaranteeBounds
} from '../../../pack-opener/_shared/http.js';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const auth = await requirePackEditorApi();
    if (auth.response) return auth.response;

    const events = await listAdminPackEvents();
    return jsonOk({ events });
  } catch (err) {
    return handlePackOpenerError(err, 'GET /admin/events');
  }
}

export async function POST(request) {
  try {
    const auth = await requirePackEditorApi();
    if (auth.response) return auth.response;

    const parsed = await parseJsonBody(request);
    if (parsed.response) return parsed.response;

    const bounds = validateGuaranteeBounds(parsed.body);
    if (bounds.response) return bounds.response;

    const result = await createPackEventWithRevision({
      payload: parsed.body,
      userId: auth.user.id
    });
    revalidatePath('/tools/pack-opener');
    return jsonOk(result, 201);
  } catch (err) {
    return handlePackOpenerError(err, 'POST /admin/events');
  }
}
