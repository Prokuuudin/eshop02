'use client';

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { mailingsHelp } from './mailings-help';

/** The built-in help of the mailings centre (stage 4c): folded by default under the section tabs. */
export function MailingsHelp(): React.ReactElement {
    const { l, language } = useAdminLocale();
    return (
        <Accordion type="single" collapsible className="mailing-help mt-3 rounded-md border border-border bg-muted/20 px-3">
            <AccordionItem value="help" className="border-b-0">
                <AccordionTrigger className="py-2 text-sm">{l('Справка: как работают рассылки', 'Help: how mailings work', 'Palīdzība: kā darbojas izsūtnes')}</AccordionTrigger>
                <AccordionContent>
                    <div className="grid gap-4 pb-2 md:grid-cols-2">
                        {mailingsHelp(language).map((section) => (
                            <section key={section.id} aria-labelledby={`mailing-help-${section.id}`} className="space-y-1">
                                <h2 id={`mailing-help-${section.id}`} className="text-sm font-semibold">{section.title}</h2>
                                {section.paragraphs.map((text) => <p key={text.slice(0, 40)} className="text-xs leading-relaxed text-muted-foreground">{text}</p>)}
                            </section>
                        ))}
                    </div>
                </AccordionContent>
            </AccordionItem>
        </Accordion>
    );
}
