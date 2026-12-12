'use client';

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import LocalizedLink from '@/components/LocalizedLink';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { MAILINGS_PATH } from './mailing-model';

/** Switch between the sections of the mailings centre. */
export function MailingsTabs({ current }: { current: 'create' | 'drafts' | 'templates' | 'history' }): React.ReactElement {
    const { l } = useAdminLocale();
    return (
        <Tabs value={current} className="mailing-center__tabs mt-4">
            <TabsList aria-label={l('Разделы рассылок', 'Mailing sections', 'Izsūtņu sadaļas')}>
                <TabsTrigger value="create" asChild>
                    <LocalizedLink href={MAILINGS_PATH}>{l('Создать рассылку', 'Create a mailing', 'Izveidot izsūtni')}</LocalizedLink>
                </TabsTrigger>
                <TabsTrigger value="drafts" asChild>
                    <LocalizedLink href={`${MAILINGS_PATH}/drafts`}>{l('Черновики', 'Drafts', 'Melnraksti')}</LocalizedLink>
                </TabsTrigger>
                <TabsTrigger value="templates" asChild>
                    <LocalizedLink href={`${MAILINGS_PATH}/templates`}>{l('Шаблоны', 'Templates', 'Veidnes')}</LocalizedLink>
                </TabsTrigger>
                <TabsTrigger value="history" asChild>
                    <LocalizedLink href={`${MAILINGS_PATH}/history`}>{l('История', 'History', 'Vēsture')}</LocalizedLink>
                </TabsTrigger>
            </TabsList>
        </Tabs>
    );
}
