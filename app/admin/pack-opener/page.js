import AdminShell from '../../components/admin/AdminShell';
import PackOpenerAdminList from '../../components/admin/pack-opener/PackOpenerAdminList.client';
import { requireBlogSessionUser } from '../../../src/lib/server/blog/auth.mjs';
import { isBlogAdmin } from '../../../src/lib/server/blog/permissions.mjs';
import { getBlogDashboardCounts } from '../../../src/lib/server/blog/repository.mjs';
import { getRedeemDashboardCounts } from '../../../src/lib/server/redeem-codes/repository.mjs';
import { listAdminPackEvents } from '../../../src/lib/server/pack-opener/repository.mjs';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Pack Opener | Zenith Admin',
  robots: {
    index: false,
    follow: false
  }
};

export default async function AdminPackOpenerPage() {
  const user = await requireBlogSessionUser({ nextPath: '/admin/pack-opener' });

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
      title="Pack Opener"
      description="Create event drafts, preview exact base and long-run odds, refresh Extra Time pools, and manage emergency pauses."
      currentPath="/admin/pack-opener"
      user={user}
      counts={counts}
    >
      <PackOpenerAdminList
        initialEvents={events}
        isAdmin={isBlogAdmin(user)}
      />
    </AdminShell>
  );
}
