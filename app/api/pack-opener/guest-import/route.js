import { getCookieFromRequest } from '../../../../src/lib/server/auth/session.mjs';
import {
  GUEST_RECEIPT_COOKIE,
  verifyGuestReceipt,
  getGuestReceiptCookieOptions
} from '../../../../src/lib/server/pack-opener/guest-token.mjs';
import { importGuestCollection } from '../../../../src/lib/server/pack-opener/repository.mjs';
import {
  handlePackOpenerError,
  isPlainObject,
  jsonError,
  jsonOk,
  parseJsonBody,
  requireAuthenticatedUser
} from '../_shared/http.js';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  try {
    const auth = await requireAuthenticatedUser(request);
    if (auth.response) return auth.response;

    const parsed = await parseJsonBody(request, { allowEmpty: true });
    if (parsed.response) return parsed.response;

    const guestItems = parsed.body.guestItems === undefined ? [] : parsed.body.guestItems;
    if (!Array.isArray(guestItems)) {
      return jsonError(400, 'INVALID_GUEST_ITEMS', 'guestItems must be an array.');
    }

    const guestPity = parsed.body.guestPity === undefined ? {} : parsed.body.guestPity;
    if (!isPlainObject(guestPity)) {
      return jsonError(400, 'INVALID_GUEST_PITY', 'guestPity must be an object.');
    }

    // Never trust client-supplied voucher balances or welcomeBonusClaimed in JSON body.
    const rawGuestCookie = getCookieFromRequest(request, GUEST_RECEIPT_COOKIE);
    const verifiedGuestReceipt = verifyGuestReceipt(rawGuestCookie);

    const result = await importGuestCollection({
      userId: auth.user.id,
      verifiedGuestReceipt,
      guestItems,
      guestPity
    });

    const response = jsonOk(result);
    response.cookies.set(GUEST_RECEIPT_COOKIE, '', {
      ...getGuestReceiptCookieOptions(),
      maxAge: 0,
      expires: new Date(0)
    });
    return response;
  } catch (err) {
    return handlePackOpenerError(err, 'POST /guest-import');
  }
}
