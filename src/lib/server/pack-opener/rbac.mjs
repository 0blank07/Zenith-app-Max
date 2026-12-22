import { NextResponse } from 'next/server';
import { getBlogSessionUser } from '../blog/auth.mjs';
import { canAccessBlogAdmin, isBlogAdmin } from '../blog/permissions.mjs';

/**
 * API-safe guard for pack-opener editor/admin endpoints.
 * Returns JSON 401/403 responses instead of framework redirects.
 */
export async function requirePackEditorApi() {
  const user = await getBlogSessionUser();
  if (!user) {
    return {
      response: NextResponse.json({ error: 'Authentication required.' }, { status: 401 })
    };
  }

  if (!canAccessBlogAdmin(user)) {
    return {
      response: NextResponse.json({ error: 'Editor or admin access required.' }, { status: 403 })
    };
  }

  return { user };
}

/**
 * API-safe guard for admin-only pack-opener endpoints (emergency Pause/Resume & Archive).
 */
export async function requirePackAdminApi() {
  const user = await getBlogSessionUser();
  if (!user) {
    return {
      response: NextResponse.json({ error: 'Authentication required.' }, { status: 401 })
    };
  }

  if (!canAccessBlogAdmin(user) || !isBlogAdmin(user)) {
    return {
      response: NextResponse.json({ error: 'Admin access required.' }, { status: 403 })
    };
  }

  return { user };
}
