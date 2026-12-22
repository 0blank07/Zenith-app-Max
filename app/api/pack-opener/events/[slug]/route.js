import { getPublicPackEventBySlug } from '../../../../../src/lib/server/pack-opener/repository.mjs';
import {
  PUBLIC_CACHE_HEADERS,
  handlePackOpenerError,
  jsonError,
  jsonOk,
  requireNonEmptyParam
} from '../../_shared/http.js';

export async function GET(_request, { params } = {}) {
  try {
    const slugCheck = requireNonEmptyParam(params?.slug, 'INVALID_SLUG', 'Event slug is required.');
    if (slugCheck.response) return slugCheck.response;

    const data = await getPublicPackEventBySlug(slugCheck.value);
    if (!data) {
      return jsonError(404, 'EVENT_NOT_FOUND', 'Pack event was not found.');
    }

    return jsonOk(data, 200, PUBLIC_CACHE_HEADERS);
  } catch (err) {
    return handlePackOpenerError(err, 'GET /events/[slug]');
  }
}
