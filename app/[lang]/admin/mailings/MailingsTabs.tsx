'use client';

import { createContext, useContext, type ReactNode } from 'react';
import LocalizedLink from '@/components/LocalizedLink';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { MAILINGS_PATH } from './mailing-model';

const TestAddressAccess = createContext(false);
const SchedulingAccess = createContext(false);
export const useMailingScheduling = (): boolean => useContext(SchedulingAccess);
type Section = 'create' | 'drafts' | 'templates' | 'history' | 'scheduled' | 'test-addresses';

export function MailingsNavigationAccess({ canManageAddresses, canSchedule = false, children }: {
    canManageAddresses: boolean; canSchedule?: boolean; children: ReactNode;
}): React.ReactElement {
    return <TestAddressAccess.Provider value={canManageAddresses}><SchedulingAccess.Provider value={canSchedule}>{children}</SchedulingAccess.Provider></TestAddressAccess.Provider>;
}

export function MailingsTabs({ current }: { current: Section }): React.ReactElement {
    const { l } = useAdminLocale();
    const canManageAddresses = useContext(TestAddressAccess);
    const sections: { id: Section; label: string }[] = [
        { id: 'create', label: l('Создать рассылку', 'Create a mailing', 'Izveidot izsūtni') },
        { id: 'drafts', label: l('Черновики', 'Drafts', 'Melnraksti') },
        { id: 'templates', label: l('Шаблоны', 'Templates', 'Veidnes') },
        { id: 'history', label: l('История', 'History', 'Vēsture') },
    ];
    if (useMailingScheduling()) sections.splice(3, 0, { id: 'scheduled', label: l('Запланированные', 'Scheduled', 'Ieplānotās') });
    if (canManageAddresses) {
        sections.push({ id: 'test-addresses', label: l('Тестовые адреса', 'Test addresses', 'Testa adreses') });
    }
    return (
        <nav className="mailing-center__tabs mt-4" aria-label={l('Разделы рассылок', 'Mailing sections', 'Izsūtņu sadaļas')}>
            <ul className="inline-flex max-w-full flex-wrap gap-1 rounded-lg bg-muted p-1 text-muted-foreground">
                {sections.map(({ id, label }) => (
                    <li key={id}>
                        <LocalizedLink href={id === 'create' ? MAILINGS_PATH : `${MAILINGS_PATH}/${id}`}
                            aria-current={current === id ? 'page' : undefined}
                            className="inline-flex rounded-md px-3 py-1 text-sm font-medium hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-background aria-[current=page]:text-foreground aria-[current=page]:shadow-sm">
                            {label}
                        </LocalizedLink>
                    </li>
                ))}
            </ul>
        </nav>
    );
}
