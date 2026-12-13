import { notFound } from 'next/navigation'
import { getServerUser } from '@/lib/server-auth'
import { hasAdminPermission } from '@/lib/admin-permissions'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { MailHistory } from './MailHistory'

export default async function MailHistoryPage({ searchParams }: {
    searchParams: Promise<{ legacyDraft?: string; sendId?: string }>;
}): Promise<React.ReactElement> {
    const user = await getServerUser();
    if (!user || !mailingCapabilities(user).canOpen) notFound();
    const canReadDeliveries = hasAdminPermission(user, 'users.manage');
    const { legacyDraft, sendId } = await searchParams;
    return <MailHistory canReadDeliveries={canReadDeliveries}
        key={sendId ?? ''} initialSend={typeof sendId === 'string' && /^[A-Za-z0-9_-]{1,72}$/u.test(sendId) ? sendId : undefined}
        canAnonymize={canReadDeliveries && user.platformRole === 'admin'}
        legacyDraft={typeof legacyDraft === 'string' && /^[A-Za-z0-9_-]{1,72}$/u.test(legacyDraft) ? legacyDraft : undefined} />;
}
