import AdminShell from '../../../components/admin/AdminShell';
import CreateEventWizard from '../../../components/admin/pack-opener/CreateEventWizard.client';
import { requireBlogSessionUser } from '../../../../src/lib/server/blog/auth.mjs';
import { isBlogAdmin } from '../../../../src/lib/server/blog/permissions.mjs';
import { getBlogDashboardCounts } from '../../../../src/lib/server/blog/repository.mjs';
import { getRedeemDashboardCounts } from '../../../../src/lib/server/redeem-codes/repository.mjs';
import { listAdminPackEvents } from '../../../../src/lib/server/pack-opener/repository.mjs';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Create Event for Pack Opener | Zenith Admin',
  robots: {
    index: false,
    follow: false
  }
};

export default async function NewPackOpenerEventPage() {
  const user = await requireBlogSessionUser({ nextPath: '/admin/pack-opener/new' });

  const [blogCounts, redeemCounts, events] = await Promise.all([
    getBlogDashboardCounts(),
    getRedeemDashboardCounts(),
    listAdminPackEvents()
  ]);

  const counts = {
    ...blogCounts,
    ...redeemCounts,
    packEventsTotal: events.length
  };

  return (
    <AdminShell
      title="Create Event for Pack Opener"
      description="Configure pools, OVR decay, duplicate checks, and inspect the complete pre-publish odds preview before publishing Revision v1."
      currentPath="/admin/pack-opener/new"
      user={user}
      counts={counts}
    >
      <CreateEventWizard
        mode="create"
        isAdmin={isBlogAdmin(user)}
      />
    </AdminShell>
  );
}
