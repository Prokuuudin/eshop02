/**
 * The built-in help of the mailings centre (stage 4c), shown under the section tabs. Plain words,
 * RU/EN/LV; kept as data so a test checks that every language has every part.
 */
export type HelpLanguage = 'ru' | 'en' | 'lv';
export type HelpSection = { id: string; title: string; paragraphs: string[] };

type Text = Record<HelpLanguage, string>;
type Section = { id: string; title: Text; paragraphs: Text[] };

const SECTIONS: Section[] = [
    {
        id: 'create',
        title: { ru: 'Как создать рассылку', en: 'How to create a mailing', lv: 'Kā izveidot izsūtni' },
        paragraphs: [
            {
                ru: 'Откройте «Создать рассылку» и выберите, что отправляете: «Рекламная рассылка» (акции, новинки — только тем, кто согласился на рекламу) или «Служебное уведомление» (о заказах, аккаунте, работе магазина — не для рекламы).',
                en: 'Open «Create a mailing» and choose what you send: «Marketing mailing» (promotions, new products — only to those who agreed to advertising) or «Service notification» (about orders, the account, how the shop works — not for advertising).',
                lv: 'Atveriet «Izveidot izsūtni» un izvēlieties, ko sūtāt: «Reklāmas izsūtne» (akcijas, jaunumi — tikai tiem, kas piekrituši reklāmai) vai «Servisa paziņojums» (par pasūtījumiem, kontu, veikala darbu — ne reklāmai).',
            },
            {
                ru: 'Выберите получателей, напишите письмо в редакторе, при необходимости заполните карточку для личного кабинета и добавьте вложения. Проверьте предпросмотр на компьютере и в мобильной ширине, затем нажмите «Отправить» и подтвердите. Отправленное сообщение отменить нельзя.',
                en: 'Choose the recipients, write the letter in the editor, fill in the card for the personal account and add attachments if needed. Check the preview at desktop and mobile width, then press «Send» and confirm. A sent message cannot be recalled.',
                lv: 'Izvēlieties saņēmējus, uzrakstiet vēstuli redaktorā, ja vajag, aizpildiet kartīti personīgajam kontam un pievienojiet pielikumus. Pārbaudiet priekšskatījumu datorā un mobilajā platumā, tad nospiediet «Nosūtīt» un apstipriniet. Nosūtītu ziņu atsaukt nevar.',
            },
        ],
    },
    {
        id: 'drafts',
        title: { ru: 'Черновик: как сохранить и продолжить работу', en: 'Drafts: saving and continuing later', lv: 'Melnraksts: kā saglabāt un turpināt darbu' },
        paragraphs: [
            {
                ru: 'Как только вы начали писать (тема, текст, карточка, вложение или выбранные получатели), рассылка сохраняется как черновик. Пустая форма черновик не создаёт. Название черновика можно задать в строке над формой.',
                en: 'As soon as you start writing (a subject, text, a card, an attachment or chosen recipients), the mailing is saved as a draft. An empty form creates no draft. You can name the draft in the line above the form.',
                lv: 'Tiklīdz sākat rakstīt (tēma, teksts, kartīte, pielikums vai izvēlēti saņēmēji), izsūtne tiek saglabāta kā melnraksts. Tukša forma melnrakstu neveido. Melnraksta nosaukumu var ievadīt rindā virs formas.',
            },
            {
                ru: 'Чтобы продолжить позже — даже после закрытия браузера или с другого компьютера, — откройте вкладку «Черновики» или сохранённую ссылку на страницу. Черновики видят все сотрудники с правом на рассылки; в списке видно, кто и когда изменял черновик.',
                en: 'To continue later — even after closing the browser or from another computer — open the «Drafts» tab or the saved page link. All staff with mailing rights see the drafts; the list shows who changed a draft and when.',
                lv: 'Lai turpinātu vēlāk — arī pēc pārlūka aizvēršanas vai no cita datora —, atveriet cilni «Melnraksti» vai saglabāto lapas saiti. Melnrakstus redz visi darbinieki ar tiesībām uz izsūtnēm; sarakstā redzams, kas un kad tos mainīja.',
            },
        ],
    },
    {
        id: 'autosave',
        title: { ru: 'Как работает автосохранение', en: 'How autosave works', lv: 'Kā darbojas automātiskā saglabāšana' },
        paragraphs: [
            {
                ru: 'Черновик сохраняется сам через 3 секунды после последней правки. Можно сохранить и сразу — кнопкой «Сохранить черновик». Перед отправкой черновик всегда сохраняется, и отправляется именно сохранённая версия.',
                en: 'The draft saves itself 3 seconds after the last change. You can also save at once with «Save draft». Before sending, the draft is always saved, and exactly the saved version is sent.',
                lv: 'Melnraksts saglabājas pats 3 sekundes pēc pēdējās izmaiņas. To var saglabāt arī uzreiz ar pogu «Saglabāt melnrakstu». Pirms sūtīšanas melnraksts vienmēr tiek saglabāts, un tiek nosūtīta tieši saglabātā versija.',
            },
            {
                ru: 'Рядом с названием видно состояние: «Не сохранено», «Сохранение…», «Сохранено в 12:03». Если связи с сервером нет — «Ошибка сохранения» и кнопка «Повторить»: правки пока есть только в этой вкладке. Пока что-то не сохранено, браузер спросит, точно ли вы хотите уйти со страницы.',
                en: 'Next to the name you see the state: «Not saved», «Saving…», «Saved at 12:03». Without a connection to the server you see «Saving failed» and «Retry»: the changes are only in this tab so far. While something is unsaved, the browser asks before you leave the page.',
                lv: 'Blakus nosaukumam redzams stāvoklis: «Nav saglabāts», «Saglabā…», «Saglabāts 12:03». Ja nav savienojuma ar serveri — «Saglabāšana neizdevās» un «Mēģināt vēlreiz»: izmaiņas pagaidām ir tikai šajā cilnē. Kamēr kaut kas nav saglabāts, pārlūks pirms lapas pamešanas jautās apstiprinājumu.',
            },
        ],
    },
    {
        id: 'conflict',
        title: { ru: 'Что делать при конфликте версий', en: 'What to do on a version conflict', lv: 'Ko darīt versiju konflikta gadījumā' },
        paragraphs: [
            {
                ru: '«Конфликт» значит, что тот же черновик или шаблон уже сохранили в другой вкладке или другой сотрудник. Автосохранение останавливается, и ничего не перезаписывается — ни ваши правки, ни чужие.',
                en: '«Conflict» means the same draft or template was already saved in another tab or by another colleague. Autosave stops and nothing is overwritten — neither your changes nor theirs.',
                lv: '«Konflikts» nozīmē, ka to pašu melnrakstu vai veidni jau saglabāja citā cilnē vai cits darbinieks. Automātiskā saglabāšana apstājas, un nekas netiek pārrakstīts — ne jūsu, ne citu izmaiņas.',
            },
            {
                ru: 'Выберите: «Открыть сохранённую версию» — увидеть то, что сохранено сейчас (ваши несохранённые правки пропадут), или «Сохранить мои правки как копию» — ваши правки станут новым черновиком или шаблоном с названием «Копия — …», а исходный останется как есть.',
                en: 'Choose: «Open the saved version» — see what is saved now (your unsaved changes are lost), or «Save my changes as a copy» — your changes become a new draft or template named «Copy — …», and the original stays as it is.',
                lv: 'Izvēlieties: «Atvērt saglabāto versiju» — redzēt to, kas saglabāts tagad (jūsu nesaglabātās izmaiņas zudīs), vai «Saglabāt manas izmaiņas kā kopiju» — jūsu izmaiņas kļūs par jaunu melnrakstu vai veidni ar nosaukumu «Kopija — …», bet oriģināls paliks nemainīts.',
            },
        ],
    },
    {
        id: 'templates',
        title: { ru: 'Как создать и использовать шаблон', en: 'How to create and use a template', lv: 'Kā izveidot un izmantot veidni' },
        paragraphs: [
            {
                ru: 'Шаблон — готовое письмо для повторного использования: тема, текст рядом с темой, письмо, тип сообщения и карточка кабинета. Получателей и вложений в шаблоне нет. Создайте шаблон во вкладке «Шаблоны» или нажмите «Сохранить как шаблон» в строке черновика — так можно сохранить и уже отправленное письмо.',
                en: 'A template is a ready letter to reuse: the subject, the preview text, the letter, the message type and the account card. It has no recipients or attachments. Create one in the «Templates» tab, or press «Save as template» in the draft line — this also works for a letter already sent.',
                lv: 'Veidne ir gatava vēstule atkārtotai izmantošanai: tēma, teksts blakus tēmai, vēstule, ziņas tips un konta kartīte. Tajā nav saņēmēju un pielikumu. Izveidojiet to cilnē «Veidnes» vai nospiediet «Saglabāt kā veidni» melnraksta rindā — tā var saglabāt arī jau nosūtītu vēstuli.',
            },
            {
                ru: '«Создать рассылку» в шаблоне открывает новую рассылку с копией его содержимого. Это независимая копия: если потом изменить или удалить шаблон, рассылка не изменится. Получателей нужно выбрать заново. Создание, открытие и правка шаблона ничего не отправляют. Служебные шаблоны изменяют только сотрудники с правом служебных уведомлений.',
                en: '«Create a mailing» on a template opens a new mailing with a copy of its content. It is an independent copy: changing or deleting the template later does not change the mailing. Choose the recipients again. Creating, opening and editing a template sends nothing. Only staff who may send service notifications change service templates.',
                lv: '«Izveidot izsūtni» veidnē atver jaunu izsūtni ar tās satura kopiju. Tā ir neatkarīga kopija: ja vēlāk veidni maina vai dzēš, izsūtne nemainās. Saņēmēji jāizvēlas no jauna. Veidnes izveide, atvēršana un rediģēšana neko nesūta. Servisa veidnes maina tikai darbinieki ar tiesībām sūtīt servisa paziņojumus.',
            },
        ],
    },
    {
        id: 'statuses',
        title: { ru: 'Что означают статусы отправки', en: 'What the send statuses mean', lv: 'Ko nozīmē sūtīšanas statusi' },
        paragraphs: [
            {
                ru: '«Черновик» — ещё не отправлялся, можно править. «Отправляется» — отправка идёт, изменить нельзя. «Отправлено» — всё доставлено почтовому серверу и в кабинеты. «Отправлено частично» — часть получателей получила сообщение, часть нет (или по ним результат неизвестен). «Результат неизвестен» — почтовый сервер не подтвердил доставку: сообщения могли уйти, а могли и нет.',
                en: '«Draft» — not sent yet, can be edited. «Sending» — the send is running, it cannot be changed. «Sent» — everything was handed to the mail server and to the accounts. «Partly sent» — some recipients got the message, some did not (or their result is unknown). «Result unknown» — the mail server did not confirm delivery: the messages may or may not have gone out.',
                lv: '«Melnraksts» — vēl nav sūtīts, var labot. «Tiek sūtīts» — sūtīšana notiek, mainīt nevar. «Nosūtīts» — viss nodots pasta serverim un kontos. «Nosūtīts daļēji» — daļa saņēmēju ziņu saņēma, daļa ne (vai rezultāts nav zināms). «Rezultāts nav zināms» — pasta serveris neapstiprināja piegādi: ziņas varēja tikt vai netikt nosūtītas.',
            },
            {
                ru: 'Если отправка долго не подтверждает завершение, она показана как «Отправка не подтверждена»: она может ещё идти или быть прервана. Такой черновик повторно не отправляется и сам в черновик не возвращается. Если никому ничего не ушло (например, у всех отозвано согласие), рассылка остаётся черновиком — её можно исправить и отправить.',
                en: 'If a send does not confirm it finished for a long time, it is shown as «Sending not confirmed»: it may still be running or may have been interrupted. Such a draft is not sent again and does not turn back into a draft by itself. If nothing went to anyone (for example, everyone withdrew consent), the mailing stays a draft — you can fix it and send it.',
                lv: 'Ja sūtīšana ilgi neapstiprina pabeigšanu, tā redzama kā «Sūtīšana nav apstiprināta»: tā var vēl notikt vai būt pārtraukta. Šāds melnraksts atkārtoti netiek sūtīts un pats neatgriežas melnrakstos. Ja nevienam nekas netika nosūtīts (piemēram, visi atsauca piekrišanu), izsūtne paliek melnraksts — to var labot un nosūtīt.',
            },
        ],
    },
    {
        id: 'no-retry',
        title: { ru: 'Почему рассылку с неизвестным результатом нельзя повторить автоматически', en: 'Why a mailing with an unknown result is not repeated automatically', lv: 'Kāpēc izsūtni ar nezināmu rezultātu nevar automātiski atkārtot' },
        paragraphs: [
            {
                ru: 'При неизвестном результате часть клиентов, возможно, уже получила письмо. Автоматический повтор отправил бы им его второй раз — это раздражает клиентов, а для рекламы может нарушить их согласие. Поэтому повтор — только вручную: создайте копию (получатели в ней не сохраняются), убедитесь, кто действительно не получил сообщение, выберите только их и отправьте.',
                en: 'With an unknown result some clients may already have the letter. An automatic retry would send it to them a second time — it annoys clients and, for advertising, may go against their consent. So a retry is manual only: make a copy (it keeps no recipients), make sure who really did not get the message, choose only them and send.',
                lv: 'Ja rezultāts nav zināms, daļa klientu, iespējams, vēstuli jau saņēma. Automātiska atkārtošana to nosūtītu otrreiz — tas kaitina klientus, un reklāmai var būt pretrunā ar viņu piekrišanu. Tāpēc atkārtošana ir tikai manuāla: izveidojiet kopiju (tajā saņēmēji netiek saglabāti), pārliecinieties, kas tiešām ziņu nesaņēma, izvēlieties tikai viņus un nosūtiet.',
            },
        ],
    },
    {
        id: 'test-letter',
        title: { ru: 'Тестовое письмо', en: 'Test letter', lv: 'Testa vēstule' },
        paragraphs: [
            {
                ru: 'Кнопка «Отправить тестовое письмо» в строке черновика отправляет письмо из формы в текущем виде на один адрес из вашего списка тестовых адресов. Список ведёт администратор: адрес закрепляется за конкретным сотрудником, его подтверждает владелец магазина. Ввести другой адрес при отправке нельзя.',
                en: 'The «Send a test letter» button in the draft line sends the letter of the form as it is now to one address from your list of test addresses. An administrator keeps the list: an address is assigned to one staff member and confirmed by the shop owner. Another address cannot be typed in when sending.',
                lv: 'Poga «Nosūtīt testa vēstuli» melnraksta rindā nosūta formas vēstuli pašreizējā veidā uz vienu adresi no jūsu testa adrešu saraksta. Sarakstu uztur administrators: adrese tiek piesaistīta konkrētam darbiniekam, to apstiprina veikala īpašnieks. Citu adresi sūtīšanas brīdī ievadīt nevar.',
            },
            {
                ru: 'В теме тестового письма — «[Тест]», вместо данных клиента подставлен пример (Anna Test). Ссылка отписки в подвале ведёт на информационную страницу и никого не отписывает. Карточка кабинета и вложения не отправляются. Тест не меняет черновик, согласия клиентов и не попадает в «Историю» рассылок и её счётчики.',
                en: 'The subject of a test letter starts with «[Тест]», a sample (Anna Test) replaces the client data. The unsubscribe link in the footer opens an information page and unsubscribes nobody. The account card and attachments are not sent. A test does not change the draft or client consents and is not part of the mailing «History» or its counts.',
                lv: 'Testa vēstules tēmā — «[Тест]», klienta datu vietā — paraugs (Anna Test). Atrakstīšanās saite kājenē atver informatīvu lapu un nevienu neatraksta. Konta kartīte un pielikumi netiek sūtīti. Tests nemaina melnrakstu, klientu piekrišanas un neparādās izsūtņu «Vēsturē» un tās skaitītājos.',
            },
            {
                ru: 'Тестов не больше 5 за 15 минут на сотрудника и 3 на один адрес. Если результат предыдущего теста неизвестен, письмо могло уйти: сначала проверьте ящик (и папку «Спам»), затем подтвердите повторную отправку. Повтор после обрыва связи тем же запросом второго письма не отправляет.',
                en: 'At most 5 tests per 15 minutes per staff member and 3 per address. If the previous test result is unknown, the letter may have left: check the mailbox (and the spam folder) first, then confirm sending again. A retry of the same request after a lost connection does not send a second letter.',
                lv: 'Ne vairāk kā 5 testi 15 minūtēs vienam darbiniekam un 3 vienai adresei. Ja iepriekšējā testa rezultāts nav zināms, vēstule varēja aiziet: vispirms pārbaudiet pastkastīti (arī mapi «Mēstules»), tad apstipriniet atkārtotu sūtīšanu. Tā paša pieprasījuma atkārtošana pēc savienojuma pārtraukuma otru vēstuli nesūta.',
            },
        ],
    },
];

export function mailingsHelp(language: HelpLanguage): HelpSection[] {
    return SECTIONS.map((section) => ({
        id: section.id,
        title: section.title[language],
        paragraphs: section.paragraphs.map((text) => text[language]),
    }));
}
