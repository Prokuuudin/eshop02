type HelpLanguage = 'ru' | 'en' | 'lv';

const hints = {
    ru: [
        'Перед отправкой сверьте число получателей. Проверить письмо — кнопка «Тестовое письмо».',
        'Черновик сохраняется сам. Если результат отправки неизвестен, сначала проверьте историю.',
    ],
    en: [
        'Check the recipient count before sending. To check the letter, use Test letter.',
        'Drafts save themselves. If a send outcome is unknown, check history first.',
    ],
    lv: [
        'Pirms sūtīšanas pārbaudiet saņēmēju skaitu. Vēstuli pārbaudiet ar pogu «Testa vēstule».',
        'Melnraksts saglabājas pats. Ja nosūtīšanas iznākums nav zināms, vispirms pārbaudiet vēsturi.',
    ],
} satisfies Record<HelpLanguage, string[]>;

export function mailingsHelp(language: HelpLanguage): string[] {
    return hints[language];
}
