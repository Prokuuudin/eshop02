'use client';

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { useAdminLocale } from '@/lib/use-admin-locale';
import LocalizedLink from '@/components/LocalizedLink';
import { mailingsHelp } from './mailings-help';
import { MAILINGS_PATH } from './mailing-model';

/** The built-in help of the mailings centre (stage 4c): folded by default under the section tabs. */
export function MailingsHelp(): React.ReactElement {
    const { l, language } = useAdminLocale();
    return (
        <Accordion type="single" collapsible className="mailing-help mt-3 rounded-md border border-border bg-muted/20 px-3">
            <AccordionItem value="help" className="border-b-0">
                <AccordionTrigger className="py-2 text-sm">{l('Справка: как работают рассылки', 'Help: how mailings work', 'Palīdzība: kā darbojas izsūtnes')}</AccordionTrigger>
                <AccordionContent>
                    <ul className="list-disc space-y-1 pb-2 pl-4 text-sm text-muted-foreground">
                        {mailingsHelp(language).map(hint => <li key={hint}>{hint}</li>)}
                    </ul>
                </AccordionContent>
            </AccordionItem>
            <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-border py-2 text-sm">
                <LocalizedLink href={`${MAILINGS_PATH}/guide`} className="underline underline-offset-4">
                    {l('Руководство со скриншотами', 'Illustrated guide', 'Rokasgrāmata ar ekrānattēliem')}
                </LocalizedLink>
                <LocalizedLink href={`${MAILINGS_PATH}/guide#checklist`} className="underline underline-offset-4">
                    {l('Краткая памятка', 'Quick checklist', 'Īsā atgādne')}
                </LocalizedLink>
            </div>
        </Accordion>
    );
}
