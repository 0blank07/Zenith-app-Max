import { getUserPackOpenerState } from '../../../../src/lib/server/pack-opener/repository.mjs';
import {
  handlePackOpenerError,
  jsonOk,
  requireAuthenticatedUser
} from '../_shared/http.js';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  try {
    const auth = await requireAuthenticatedUser(request);
    if (auth.response) return auth.response;

    const state = await getUserPackOpenerState(auth.user.id);
    return jsonOk(state);
  } catch (err) {
    return handlePackOpenerError(err, 'GET /state');
  }
}
