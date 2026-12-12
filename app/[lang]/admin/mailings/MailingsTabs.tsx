'use client';

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import LocalizedLink from '@/components/LocalizedLink';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { MAILINGS_PATH } from './mailing-model';

/** The sections of the mailings centre: «Создать рассылку» and «Черновики» (stage 4b). */
export function MailingsTabs({ current }: { current: 'create' | 'drafts' }): React.ReactElement {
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
            </TabsList>
        </Tabs>
    );
}
