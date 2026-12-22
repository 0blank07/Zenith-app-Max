import { notFound } from 'next/navigation';
import AdminShell from '../../../components/admin/AdminShell';
import CreateEventWizard from '../../../components/admin/pack-opener/CreateEventWizard.client';
import { requireBlogSessionUser } from '../../../../src/lib/server/blog/auth.mjs';
import { isBlogAdmin } from '../../../../src/lib/server/blog/permissions.mjs';
import { getBlogDashboardCounts } from '../../../../src/lib/server/blog/repository.mjs';
import { getRedeemDashboardCounts } from '../../../../src/lib/server/redeem-codes/repository.mjs';
import {
  PackOpenerError,
  getAdminPackEvent,
  listAdminPackEvents
} from '../../../../src/lib/server/pack-opener/repository.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Edit Pack Opener Event | Zenith Admin',
  robots: {
    index: false,
    follow: false
  }
};

export default async function EditPackOpenerEventPage({ params }) {
  const eventId = typeof params?.id === 'string' ? params.id.trim() : '';
  const user = await requireBlogSessionUser({
    nextPath: eventId ? `/admin/pack-opener/${encodeURIComponent(eventId)}` : '/admin/pack-opener'
  });

  if (!eventId || !UUID_RE.test(eventId)) {
    notFound();
  }

  let eventData = null;
  let blogCounts;
  let redeemCounts;
  let events;
  try {
    [blogCounts, redeemCounts, events, eventData] = await Promise.all([
      getBlogDashboardCounts(),
      getRedeemDashboardCounts(),
      listAdminPackEvents(),
      getAdminPackEvent(eventId)
    ]);
  } catch (err) {
    if (err instanceof PackOpenerError && (err.status === 400 || err.code === 'INVALID_ID')) {
      notFound();
    }
    throw err;
  }

  if (!eventData?.event) {
    notFound();
  }

  const counts = {
    ...blogCounts,
    ...redeemCounts,
    packEventsTotal: events.length
  };

  const maxRev = (eventData.revisions || []).reduce(
    (max, rev) => Math.max(max, Number(rev.revisionNumber) || 0),
    Number(eventData.activeRevision?.revisionNumber) || 0
  );

  return (
    <AdminShell
      title={`Edit: ${eventData.event.name}`}
      description={`Publish Revision v${maxRev + 1} with live odds preview and pity migration policy selection.`}
      currentPath={`/admin/pack-opener/${eventData.event.id}`}
      user={user}
      counts={counts}
    >
      <CreateEventWizard
        mode="edit"
        initialData={eventData}
        nextRevisionNumber={maxRev + 1}
        isAdmin={isBlogAdmin(user)}
      />
    </AdminShell>
  );
}
