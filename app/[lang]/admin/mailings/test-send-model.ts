/**
 * Wording of the test letter dialog (stage 5c): what a stored test result and a refusal of
 * POST /api/admin/mailings/test mean for the operator. Pure, so the meaning is unit-tested.
 */
import { mailErrorMessage } from './editor/mail-editor-model';

type Translate = (ru: string, en: string, lv: string) => string;
export type TestTone = 'ok' | 'warn' | 'error';

export function testAddressEmptyHint(canManage: boolean, l: Translate): string {
    return canManage ? l(
        'У вас пока нет тестового адреса. Согласуйте адрес с владельцем магазина и назначьте его себе в разделе «Тестовые адреса».',
        'You have no test address yet. Confirm an address with the shop owner and assign it to yourself in Test addresses.',
        'Jums vēl nav testa adreses. Saskaņojiet adresi ar veikala īpašnieku un piešķiriet to sev sadaļā «Testa adreses».',
    ) : l(
        'У вас пока нет тестового адреса. Попросите ответственного администратора проверить доступ и назначить вам согласованный адрес.',
        'You have no test address yet. Ask the administrator responsible for mailings to check your access and assign an approved address.',
        'Jums vēl nav testa adreses. Lūdziet par izsūtnēm atbildīgo administratoru pārbaudīt jūsu piekļuvi un piešķirt apstiprinātu adresi.',
    );
}

export function testAddressLoadError(status: number | undefined, l: Translate): string {
    if (status === 401) return l(
        'Сеанс закончился. Войдите снова и откройте тестовое письмо.',
        'Your session expired. Sign in again and reopen the test letter.',
        'Sesija ir beigusies. Piesakieties vēlreiz un atveriet testa vēstuli.',
    );
    if (status === 403) return testErrorMessage({ error: 'forbidden' }, l);
    return l(
        'Не удалось загрузить тестовые адреса. Закройте окно и откройте его снова.',
        'Could not load test addresses. Close and reopen this dialog.',
        'Neizdevās ielādēt testa adreses. Aizveriet un vēlreiz atveriet šo logu.',
    );
}

/** The stored result of one test letter (its single email delivery). */
export function testResultMessage(status: string | null | undefined, reason: string | null | undefined, l: Translate): { tone: TestTone; text: string } {
    switch (status) {
        case 'smtp_accepted': return { tone: 'ok', text: l('Принято почтовым сервером. Проверьте ящик, в том числе папку «Спам».', 'Accepted by the mail server. Check the mailbox, including the spam folder.', 'Pasta serveris pieņēma. Pārbaudiet pastkastīti, arī mapi «Mēstules».') };
        case 'smtp_unknown': return { tone: 'warn', text: l('Исход неизвестен: письмо могло уйти. Сначала проверьте ящик; повторная отправка — только с подтверждением.', 'Outcome unknown: the letter may have left. Check the mailbox first; sending again needs a confirmation.', 'Iznākums nezināms: vēstule varēja aiziet. Vispirms pārbaudiet pastkastīti; atkārtota sūtīšana — tikai ar apstiprinājumu.') };
        case 'failed_confirmed': return { tone: 'error', text: l('Почтовый сервер отказал. Письмо не отправлено.', 'The mail server refused. The letter was not sent.', 'Pasta serveris atteica. Vēstule nav nosūtīta.') };
        case 'not_started': return { tone: 'error', text: l('Отправка не начиналась: почтовый сервер не вызывался.', 'Sending did not start: the mail server was not called.', 'Sūtīšana netika sākta: pasta serveris netika izsaukts.') };
        case 'skipped': return reason === 'test_address_revoked'
            ? { tone: 'error', text: l('Адрес убран из списка до отправки. Письмо не отправлено.', 'The address was removed from the list before sending. The letter was not sent.', 'Adrese tika izņemta no saraksta pirms sūtīšanas. Vēstule nav nosūtīta.') }
            : { tone: 'error', text: l('Письмо не отправлено.', 'The letter was not sent.', 'Vēstule nav nosūtīta.') };
        case 'pending':
        case 'started': return { tone: 'warn', text: l('Отправка не завершена: исход неизвестен.', 'Sending did not finish: the outcome is unknown.', 'Sūtīšana nav pabeigta: iznākums nezināms.') };
        default: return { tone: 'error', text: l('Результат неизвестен.', 'The result is unknown.', 'Rezultāts nav zināms.') };
    }
}

/** A refusal of the test route. Content errors reuse the editor's wording. */
export function testErrorMessage(error: { error?: string; path?: string; reason?: string; max?: number; windowMinutes?: number }, l: Translate): string {
    switch (error.error) {
        case 'test_address_required': return l('Выберите адрес.', 'Choose an address.', 'Izvēlieties adresi.');
        case 'test_address_not_allowed': return l('Этот адрес больше не разрешён для ваших тестов. Обновите список.', 'This address is no longer allowed for your tests. Refresh the list.', 'Šī adrese vairs nav atļauta jūsu testiem. Atjaunojiet sarakstu.');
        case 'test_rate_limited': return l(
            `Слишком много тестовых писем. Повторите позже (окно ${error.windowMinutes ?? 15} мин).`,
            `Too many test letters. Try again later (${error.windowMinutes ?? 15} min window).`,
            `Pārāk daudz testa vēstuļu. Mēģiniet vēlāk (${error.windowMinutes ?? 15} min logs).`);
        case 'previous_test_unknown': return l(
            'Исход предыдущего теста на этот адрес неизвестен: письмо могло уйти. Проверьте ящик и подтвердите повторную отправку.',
            'The outcome of the previous test to this address is unknown: the letter may have left. Check the mailbox and confirm sending again.',
            'Iepriekšējā testa uz šo adresi iznākums nav zināms: vēstule varēja aiziet. Pārbaudiet pastkastīti un apstipriniet atkārtotu sūtīšanu.');
        case 'idempotency_conflict': return l('Запрос уже использован с другим письмом. Откройте отправку заново.', 'The request was already used for another letter. Open the dialog again.', 'Pieprasījums jau izmantots citai vēstulei. Atveriet dialogu no jauna.');
        case 'in_progress': return l('Тест уже отправляется. Подождите результата.', 'A test is already being sent. Wait for the result.', 'Tests jau tiek sūtīts. Gaidiet rezultātu.');
        case 'mail_send_interrupted': return l('Отправка теста прервана: исход неизвестен.', 'The test send was interrupted: the outcome is unknown.', 'Testa sūtīšana pārtraukta: iznākums nezināms.');
        case 'forbidden': return l(
            'Для теста нужны права на отправку этого вида письма. Обратитесь к ответственному администратору.',
            'Sending a test requires permission to send this kind of email. Ask the administrator responsible for mailings.',
            'Testa vēstulei vajadzīgas tiesības sūtīt šāda veida vēstules. Sazinieties ar par izsūtnēm atbildīgo administratoru.',
        );
        case 'image_https_unavailable': return l('Картинки письма нельзя показать: адрес сайта не https.', 'The letter images cannot be shown: the site address is not https.', 'Vēstules attēlus nevar parādīt: vietnes adrese nav https.');
        case 'rendered_too_large': return l('Письмо слишком большое.', 'The letter is too large.', 'Vēstule ir pārāk liela.');
        case 'network':
        case 'internal_error': return l('Не удалось связаться с сервером. Повторите — тот же запрос не отправит второе письмо.', 'Could not reach the server. Retry — the same request does not send a second letter.', 'Neizdevās sazināties ar serveri. Atkārtojiet — tas pats pieprasījums neizsūtīs otru vēstuli.');
        default: return mailErrorMessage(error, l);
    }
}
