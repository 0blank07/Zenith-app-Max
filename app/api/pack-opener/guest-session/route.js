import { randomUUID } from 'node:crypto';
import { MAX_VOUCHERS, WELCOME_VOUCHERS } from '../../../../src/lib/pack-opener/constants.mjs';
import {
  getUtcDateString,
  getNextUtcResetIso,
  applyDailyGrant
} from '../../../../src/lib/pack-opener/wallet.mjs';
import { getCookieFromRequest } from '../../../../src/lib/server/auth/session.mjs';
import {
  GUEST_RECEIPT_COOKIE,
  signGuestReceipt,
  verifyGuestReceipt,
  getGuestReceiptCookieOptions
} from '../../../../src/lib/server/pack-opener/guest-token.mjs';
import {
  handlePackOpenerError,
  jsonError,
  jsonOk,
  parseJsonBody
} from '../_shared/http.js';

export const dynamic = 'force-dynamic';

function readVerifiedGuestCookie(request) {
  const rawToken = getCookieFromRequest(request, GUEST_RECEIPT_COOKIE);
  if (!rawToken) {
    return { rawToken: null, verified: null, invalidCookie: false };
  }
  const verified = verifyGuestReceipt(rawToken);
  return { rawToken, verified, invalidCookie: !verified };
}

export async function GET(request) {
  try {
    const now = new Date();
    const { verified, invalidCookie } = readVerifiedGuestCookie(request);

    return jsonOk({
      hasReceipt: Boolean(verified),
      receipt: verified,
      invalidCookie,
      serverNowUtc: now.toISOString(),
      nextGrantAtUtc: getNextUtcResetIso(now)
    });
  } catch (err) {
    return handlePackOpenerError(err, 'GET /guest-session');
  }
}

export async function POST(request) {
  try {
    const parsed = await parseJsonBody(request, { allowEmpty: true });
    if (parsed.response) return parsed.response;

    const now = new Date();
    const todayUtc = getUtcDateString(now);
    const { verified } = readVerifiedGuestCookie(request);

    let nextPayload;
    let grantedAmount = 0;
    let walletFull = false;

    if (!verified) {
      nextPayload = {
        gid: randomUUID(),
        welcomeBonusClaimed: true,
        vouchersRemaining: WELCOME_VOUCHERS,
        lastGrantDateUtc: todayUtc
      };
      grantedAmount = WELCOME_VOUCHERS;
    } else {
      const grant = applyDailyGrant({
        vouchersRemaining: verified.vouchersRemaining,
        lastGrantDateUtc: verified.lastGrantDateUtc,
        now
      });
      grantedAmount = grant.grantedAmount;
      walletFull = grant.walletFull;

      // Only allow client sync to reduce the server-signed receipt balance, never inflate it.
      let nextBalance = grant.vouchersRemaining;
      const reported = parsed.body.vouchersRemaining;
      if (typeof reported === 'number' && Number.isFinite(reported) && reported >= 0) {
        nextBalance = Math.min(grant.vouchersRemaining, Math.floor(reported));
      }

      nextPayload = {
        gid: verified.gid,
        welcomeBonusClaimed: true,
        vouchersRemaining: nextBalance,
        lastGrantDateUtc: grant.lastGrantDateUtc
      };
      walletFull = nextBalance >= MAX_VOUCHERS;
    }

    let token;
    try {
      token = signGuestReceipt({ ...nextPayload, iat: Math.floor(now.getTime() / 1000) });
    } catch {
      return jsonError(503, 'GUEST_SESSION_UNAVAILABLE', 'Guest session signing is unavailable.');
    }

    const signedPayload = verifyGuestReceipt(token) || nextPayload;
    const response = jsonOk({
      hasReceipt: true,
      receipt: signedPayload,
      grantedAmount,
      walletFull,
      serverNowUtc: now.toISOString(),
      nextGrantAtUtc: getNextUtcResetIso(now)
    });
    response.cookies.set(GUEST_RECEIPT_COOKIE, token, getGuestReceiptCookieOptions());
    return response;
  } catch (err) {
    return handlePackOpenerError(err, 'POST /guest-session');
  }
}
