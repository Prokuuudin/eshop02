type HelpLanguage = 'ru' | 'en' | 'lv';

const hints = {
    ru: [
        'Перед отправкой проверьте число писем и уведомлений в кабинете. Пробное письмо отправляйте через «Отправить тестовое письмо».',
        'Дождитесь отметки «Сохранено» перед закрытием черновика. При неизвестном результате сначала проверьте историю.',
    ],
    en: [
        'Check the email and account notification counts before sending. Use Send a test letter to check the email.',
        'Wait for Saved before closing a draft. If the outcome is unknown, check history first.',
    ],
    lv: [
        'Pirms sūtīšanas pārbaudiet vēstuļu un konta paziņojumu skaitu. Pārbaudei izvēlieties «Nosūtīt testa vēstuli».',
        'Pirms melnraksta aizvēršanas sagaidiet atzīmi «Saglabāts». Ja iznākums nav zināms, vispirms pārbaudiet vēsturi.',
    ],
} satisfies Record<HelpLanguage, string[]>;

export function mailingsHelp(language: HelpLanguage): string[] {
    return hints[language];
}
