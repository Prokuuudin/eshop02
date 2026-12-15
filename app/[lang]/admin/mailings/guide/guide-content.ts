import type { Language } from '@/data/translations';

export const guideSections = [
    [
        "start",
        [
            "Перед началом",
            "Getting started",
            "Pirms darba"
        ],
        null,
        [
            [
                "Откройте «Маркетинг → Рассылки». Для новой отправки выберите «Создать рассылку». «Черновики» продолжают работу, «Шаблоны» хранят заготовки, «История» показывает результаты.",
                "Open Marketing → Mailings. Choose Create a mailing to begin. Drafts are for unfinished work, Templates for reusable content, and History for results.",
                "Atveriet «Mārketings → Izsūtnes». Lai sāktu, izvēlieties «Izveidot izsūtni». «Melnraksti» ļauj turpināt darbu, «Veidnes» glabā sagataves, «Vēsture» rāda rezultātus."
            ],
            [
                "Выберите вид сообщения по его содержанию. Акции, новинки и скидки относятся к рекламе. Изменение графика выдачи заказов или сведения об аккаунте относятся к служебным уведомлениям.",
                "Choose the type by the purpose of the message. Promotions, new products and discounts are marketing. Changes to order pickup hours and account information are service notices.",
                "Izvēlieties ziņas veidu pēc tās mērķa. Akcijas, jaunumi un atlaides ir reklāma. Pasūtījumu saņemšanas laika izmaiņas un konta informācija ir servisa paziņojumi."
            ],
            [
                "Служебные уведомления и управление тестовыми адресами доступны администратору магазина с нужными правами. Если нужного действия нет, обратитесь к ответственному администратору.",
                "Service notices and test address management require the appropriate shop administrator access. If an action is missing, ask the administrator responsible for mailings.",
                "Servisa paziņojumiem un testa adrešu pārvaldībai vajadzīgas atbilstošas veikala administratora tiesības. Ja darbība nav pieejama, sazinieties ar atbildīgo administratoru."
            ]
        ]
    ],
    [
        "marketing",
        [
            "Пример 1. Рекламная рассылка",
            "Example 1. Marketing mailing",
            "1. piemērs. Reklāmas izsūtne"
        ],
        "marketing",
        [
            [
                "В «Создать рассылку» выберите «Рекламная рассылка». Пример — письмо «Зимний уход» о подборке средств для волос.",
                "Under Create a mailing, select Marketing mailing. In this example, send a “Winter hair care” selection.",
                "Sadaļā «Izveidot izsūtni» izvēlieties «Reklāmas izsūtne». Piemērs ir vēstule «Matu kopšana ziemā» par matu kopšanas līdzekļu izlasi."
            ],
            [
                "По умолчанию письмо получат все подписчики, согласные на рекламу; их число видно сразу. «Выбрать вручную» открывает список адресов, «Другие получатели» — сегмент, подписчиков без аккаунта или клиентов с аккаунтом (если нужны карточки в кабинете). Для примера оставьте всех подписчиков.",
                "By default the letter goes to all subscribers who agreed to marketing; their number is shown at once. Pick by hand opens the address list; Other recipients offers a segment, subscribers without accounts or clients with accounts (for account cards). For the example, keep all subscribers.",
                "Pēc noklusējuma vēstuli saņems visi abonenti, kas piekrituši reklāmai; viņu skaits redzams uzreiz. «Izvēlēties manuāli» atver adrešu sarakstu, «Citi saņēmēji» — segmentu, abonentus bez konta vai klientus ar kontu (ja vajadzīgas kartītes kontā). Piemērā atstājiet visus abonentus."
            ],
            [
                "Введите тему и, при желании, строку рядом с темой. Напишите текст, перетащите или вставьте фото подборки, добавьте ссылку и кнопку «Открыть каталог». Нажмите «Предпросмотр», проверьте вид на компьютере и телефоне и отправьте «Тестовое письмо».",
                "Enter the subject and, if you like, the preview text. Write the text, drop or paste an image of the selection, add a link and a “Browse the catalogue” button. Select Preview, check the desktop and mobile view and send a Test letter.",
                "Ievadiet tēmu un, ja vēlaties, tekstu blakus tēmai. Uzrakstiet tekstu, ievelciet vai ielīmējiet izlases attēlu, pievienojiet saiti un pogu «Atvērt katalogu». Nospiediet «Priekšskatījums», pārbaudiet skatu datorā un tālrunī un nosūtiet «Testa vēstule»."
            ],
            [
                "В «Когда отправить» оставьте «Сейчас». Сверьте число получателей на кнопке «Отправить» и подтвердите один раз. Откройте «Историю» и проверьте итог по каждому каналу.",
                "Under When to send, keep Now. Check the recipient count on the Send button and confirm once. Open History and check the outcome for each channel.",
                "Sadaļā «Kad sūtīt» atstājiet «Tagad». Pārbaudiet saņēmēju skaitu uz pogas «Nosūtīt» un apstipriniet vienreiz. Atveriet «Vēsture» un pārbaudiet iznākumu katrā kanālā."
            ]
        ]
    ],
    [
        "service",
        [
            "Пример 2. Служебное уведомление",
            "Example 2. Service notification",
            "2. piemērs. Servisa paziņojums"
        ],
        "service",
        [
            [
                "В «Создать рассылку» выберите «Служебное уведомление» и тип «Информация». Пример — «Изменилось время выдачи заказов». Укажите новый график без рекламных предложений.",
                "Under Create a mailing, choose Service notification and the Information type. In this example, tell customers that order pickup hours have changed. Give the new hours without offers.",
                "Sadaļā «Izveidot izsūtni» izvēlieties «Servisa paziņojums» un veidu «Informācija». Piemērs — ziņa par pasūtījumu saņemšanas laika izmaiņām. Norādiet jauno laiku bez reklāmas piedāvājumiem."
            ],
            [
                "Найдите и отметьте только клиентов, которых касается изменение. Выберите email, личный кабинет или оба канала. Сверьте отдельно число писем и карточек. Выбор канала учитывает настройки клиента.",
                "Find and select only the customers affected. Choose email, customer account or both. Check the email and card counts separately. The channel choice respects each customer’s settings.",
                "Atrodiet un atzīmējiet tikai klientus, uz kuriem izmaiņas attiecas. Izvēlieties e-pastu, klienta kontu vai abus. Atsevišķi pārbaudiet vēstuļu un kartīšu skaitu. Kanāla izvēle ievēro klienta iestatījumus."
            ],
            [
                "Заполните письмо и отдельно заголовок и текст карточки. Для карточки используйте ссылку на страницу магазина и обычный текст. Проверьте предпросмотр карточки, а для email отправьте «Тестовое письмо».",
                "Fill in the email and, separately, the account card title and message. Use a shop page link and plain text in the card. Check the card preview and send a Test letter for the email.",
                "Aizpildiet vēstuli un atsevišķi kartītes virsrakstu un tekstu. Kartītē izmantojiet veikala lapas saiti un vienkāršu tekstu. Pārbaudiet kartītes priekšskatījumu, bet e-pastam nosūtiet «Testa vēstule»."
            ],
            [
                "Отметьте «Это служебное сообщение, а не реклама», сверьте список и числа, затем отправьте с одним подтверждением. В «Истории» проверьте отдельно, сколько писем принято и сколько карточек размещено.",
                "Tick the confirmation that this is a service message. Review the list and counts, then send with one confirmation. In History, check how many emails were accepted and how many cards were posted.",
                "Atzīmējiet apstiprinājumu, ka ziņa ir servisa paziņojums. Pārbaudiet sarakstu un skaitu, tad apstipriniet sūtīšanu vienreiz. Sadaļā «Vēsture» pārbaudiet pieņemto vēstuļu un ievietoto kartīšu skaitu."
            ]
        ]
    ],
    [
        "consent",
        [
            "Согласия и каналы",
            "Consent and channels",
            "Piekrišana un kanāli"
        ],
        null,
        [
            [
                "Для рекламного email нужно согласие клиента или подтверждённая подписка. Отписанные адреса исключаются, даже если раньше было согласие. Неподтверждённая подписка не подходит. Подписчикам без аккаунта доступен только email.",
                "Marketing email requires customer consent or a confirmed subscription. Opted-out addresses are excluded even if they previously consented. An unconfirmed subscription is insufficient. Subscribers without accounts can only receive email.",
                "Reklāmas e-pastam vajadzīga klienta piekrišana vai apstiprināts abonements. Adreses ar atteikumu tiek izslēgtas arī tad, ja agrāk bija piekrišana. Neapstiprināts abonements neder. Abonenti bez konta var saņemt tikai e-pastu."
            ],
            [
                "Для рекламной карточки требуется согласие в аккаунте. Служебное уведомление идёт по настройкам клиента. Переключатель каналов может только ограничить доставку. Если после отбора никого нет, проверьте аудиторию и каналы.",
                "A marketing card requires consent in the account. Service notices follow the customer’s settings. The channel selector can only narrow delivery. If no eligible recipients remain, check the audience and channels.",
                "Reklāmas kartītei vajadzīga piekrišana kontā. Servisa paziņojums ievēro klienta iestatījumus. Kanālu izvēle var tikai sašaurināt piegādi. Ja pēc atlases nav saņēmēju, pārbaudiet auditoriju un kanālus."
            ]
        ]
    ],
    [
        "editor",
        [
            "Редактор и предпросмотр",
            "Editor and preview",
            "Redaktors un priekšskatījums"
        ],
        "editor",
        [
            [
                "Заполните тему и, при желании, строку рядом с темой. На панели текста — жирный, курсив, заголовок, список и ссылка; подзаголовок, подчёркивание и нумерованный список — в меню «…». Блоки письма перемещаются стрелками или перетаскиванием.",
                "Enter a subject and, optionally, a preview line. The text toolbar has bold, italic, heading, list and link; subheading, underline and numbered list are in the “…” menu. Reorder blocks with the arrows or by dragging.",
                "Ievadiet tēmu un, ja vēlaties, tekstu blakus tēmai. Teksta joslā ir treknraksts, slīpraksts, virsraksts, saraksts un saite; apakšvirsraksts, pasvītrojums un numurēts saraksts — izvēlnē «…». Blokus var pārkārtot ar bultiņām vai velkot."
            ],
            [
                "Перетащите изображение в письмо или вставьте его из буфера (Ctrl+V) — появится новый блок. Можно также нажать «Загрузить» или выбрать «Из загруженных». Подходят JPEG, PNG и WebP до 10 МБ: большие снимки автоматически уменьшаются без потери вида и пропорций. Описание изображения заполняется темой письма автоматически. Изменить его или оставить пустым для декоративного изображения можно в «Дополнительных настройках» блока. Для кнопки укажите понятный текст и адрес. Ссылки начинаются с https:// или с пути страницы магазина, например /lv/catalog.",
                "Drop an image into the letter or paste it (Ctrl+V) — a new block appears. You can also select Upload or From uploaded. JPEG, PNG and WebP up to 10 MB work: large photos are reduced automatically, keeping their look and proportions. The image description is filled in from the subject automatically. To change it, or leave it empty for a decorative image, open More settings in the block. Give each button a clear label and destination. Use an https:// link or a shop path such as /lv/catalog.",
                "Ievelciet attēlu vēstulē vai ielīmējiet to (Ctrl+V) — parādīsies jauns bloks. Var arī nospiest «Augšupielādēt» vai izvēlēties «No augšupielādētajiem». Der JPEG, PNG un WebP līdz 10 MB: lieli attēli tiek automātiski samazināti, saglabājot izskatu un proporcijas. Attēla apraksts tiek aizpildīts automātiski no e-pasta tēmas. Lai to mainītu vai dekoratīvam attēlam atstātu tukšu, atveriet bloka «Papildu iestatījumi». Pogai norādiet skaidru tekstu un adresi. Izmantojiet https:// saiti vai veikala ceļu, piemēram, /lv/catalog."
            ],
            [
                "Нажмите «Предпросмотр». В окне переключайте «Компьютер» и «Телефон», проверьте порядок, текст, ссылки и кнопку. Черновик сохраняется автоматически — рядом с названием видно «Сохранено» и время.",
                "Select Preview. In the window, switch between Desktop and Mobile and check the order, text, links and button. The draft saves itself — Saved and the time appear next to its name.",
                "Nospiediet «Priekšskatījums». Logā pārslēdziet «Dators» un «Tālrunis», pārbaudiet secību, tekstu, saites un pogu. Melnraksts saglabājas automātiski — blakus nosaukumam redzams «Saglabāts» un laiks."
            ]
        ]
    ],
    [
        "test",
        [
            "Тестовые адреса и пробное письмо",
            "Test addresses and test email",
            "Testa adreses un testa vēstule"
        ],
        "test",
        [
            [
                "Если адрес ещё не назначен, обратитесь к ответственному администратору. Администратор с правом управления открывает «Тестовые адреса», выбирает будущего отправителя и добавляет согласованный с владельцем точный адрес. Используйте ящик, который отправитель контролирует. Чтобы убрать адрес из выбора, нажмите «Отключить» и подтвердите.",
                "If you have no test address, ask the administrator responsible for mailings. An administrator with management access opens Test addresses, chooses the sender and adds the exact address approved by the shop owner. Use a mailbox the sender controls. To remove an address from the picker, select Disable and confirm.",
                "Ja testa adreses vēl nav, sazinieties ar atbildīgo administratoru. Administrators ar pārvaldības tiesībām atver «Testa adreses», izvēlas sūtītāju un pievieno ar īpašnieku saskaņotu precīzu adresi. Izmantojiet sūtītāja pārvaldītu pastkastīti. Lai izņemtu adresi no izvēlnes, nospiediet «Atspējot» un apstipriniet."
            ],
            [
                "В строке черновика нажмите «Тестовое письмо», выберите разрешённый адрес и нажмите «Отправить тест». В следующий раз последний использованный адрес будет выбран сам, пока он остаётся в вашем списке. Проверьте входящие и спам, тему с пометкой «[Тест]», строку рядом с темой, изображение, ссылки и кнопку.",
                "In the draft bar, select Test letter, choose an approved address and select Send the test. Next time the last address you used is preselected while it stays on your list. Check the inbox and spam folder, the subject marked “[Тест]”, the preview line, image, links and button.",
                "Melnraksta joslā izvēlieties «Testa vēstule», atlasiet atļautu adresi un nospiediet «Nosūtīt testu». Nākamreiz pēdējā izmantotā adrese būs atlasīta automātiski, kamēr tā ir jūsu sarakstā. Pārbaudiet iesūtni un mēstules, tēmu ar atzīmi «[Тест]», tekstu blakus tēmai, attēlu, saites un pogu."
            ],
            [
                "В тесте используются вымышленные данные. Карточка кабинета и вложения остаются вне теста. Проверяйте карточку в предпросмотре. Итог теста ищите в «Ваши последние тесты» в этом же окне. При неизвестном результате сначала проверьте ящик и недавние тесты.",
                "The test uses sample details. Account cards and attachments are outside the email test. Use the card preview for the account message. Find test results under Your recent tests in the same dialog. For an unknown outcome, check the mailbox and recent tests first.",
                "Testā izmanto parauga datus. Konta kartīte un pielikumi testa vēstulē neietilpst. Kartīti pārbaudiet priekšskatījumā. Testa iznākumu skatiet «Jūsu pēdējie testi» tajā pašā logā. Ja iznākums nav zināms, vispirms pārbaudiet pastkastīti un nesenos testus."
            ]
        ]
    ],
    [
        "drafts",
        [
            "Черновики, шаблоны и копии",
            "Drafts, templates and copies",
            "Melnraksti, veidnes un kopijas"
        ],
        "drafts",
        [
            [
                "Назовите черновик. Он сохраняется сам через несколько секунд после правки — появится «Сохранено». При ошибке нажмите «Повторить». Позже откройте нужную запись в «Черновиках». При конфликте откройте сохранённую версию либо сохраните свои правки как отдельную копию.",
                "Name the draft. It saves itself a few seconds after each edit and shows Saved. If saving fails, select Retry. Open it later from Drafts. If someone saved changes first, open the saved version or keep your edits in a separate copy.",
                "Nosauciet melnrakstu. Tas saglabājas pats dažas sekundes pēc labojuma — parādās «Saglabāts». Kļūdas gadījumā nospiediet «Mēģināt vēlreiz». Vēlāk atveriet to sadaļā «Melnraksti». Konflikta gadījumā atveriet saglabāto versiju vai saglabājiet savas izmaiņas atsevišķā kopijā."
            ],
            [
                "Создайте заготовку во вкладке «Шаблоны» или нажмите «Сохранить как шаблон» в черновике. «Создать рассылку» из шаблона открывает самостоятельную копию. Выберите получателей и при необходимости добавьте вложения заново.",
                "Create reusable content in Templates or select Save as template in a draft. Create a mailing from a template opens an independent copy. Choose recipients and add any attachments again.",
                "Izveidojiet sagatavi sadaļā «Veidnes» vai melnrakstā nospiediet «Saglabāt kā veidni». «Izveidot izsūtni» no veidnes atver neatkarīgu kopiju. Atlasiet saņēmējus un vajadzības gadījumā atkārtoti pievienojiet pielikumus."
            ],
            [
                "Для копии прошедшей рассылки откройте «История → Открыть → Создать черновик». В ней получателей выбирают заново. При «Дублировать» из «Черновиков» аудитория может перенестись. Прочитайте сообщение о переносе и сверьте аудиторию и каналы перед отправкой.",
                "To copy a past mailing, open History → Open → Create a draft. Choose recipients again. Duplicate in Drafts may carry the audience over. Read the notice and check the audience and channels before sending.",
                "Lai kopētu iepriekšēju izsūtni, atveriet «Vēsture → Atvērt → Izveidot melnrakstu». Atlasiet saņēmējus no jauna. Izvēloties «Dublēt» sadaļā «Melnraksti», auditorija var tikt pārnesta. Izlasiet paziņojumu un pārbaudiet auditoriju un kanālus pirms sūtīšanas."
            ]
        ]
    ],
    [
        "history",
        [
            "История и действия при ошибках",
            "History and what to do if something goes wrong",
            "Vēsture un rīcība kļūdu gadījumā"
        ],
        "history",
        [
            [
                "Откройте «История». В списке у каждой рассылки видно, сколько писем принято SMTP-сервером (это ещё не подтверждение доставки), сколько ошибок и неизвестных результатов. «Открыть» показывает сохранённое письмо, а «Подробнее» — технические детали: разбивку по каналам, причинам и получателям. Для старых отправок есть архив с доступными счётчиками.",
                "Open History. Each mailing in the list shows how many emails were accepted by the SMTP server (not yet a confirmed delivery), failed or have an unknown outcome. Open shows the saved letter; More details shows the technical breakdown by channel, reason and recipient. For older sends, the archive shows the counts that are available.",
                "Atveriet «Vēsture». Sarakstā katrai izsūtnei redzams, cik vēstuļu pieņēma SMTP serveris (tas vēl nav piegādes apstiprinājums), cik kļūdu un nezināmu iznākumu. «Atvērt» parāda saglabāto vēstuli, bet «Sīkāk» — tehnisko sadalījumu pa kanāliem, iemesliem un saņēmējiem. Vecākām izsūtnēm arhīvā ir pieejamie skaitītāji."
            ],
            [
                "При успехе «Принято почтовой службой» означает, что письма приняты для доставки. Получение и прочтение остаются неизвестными. «Размещено в личном кабинете» означает, что карточка появилась в аккаунте.",
                "On success, Accepted by the mail service means the emails were accepted for delivery. Receipt and reading remain unconfirmed. Posted to the customer account means the card is available in the account.",
                "Veiksmīgas sūtīšanas gadījumā «Pieņēma pasta pakalpojums» nozīmē, ka vēstules pieņemtas piegādei. Saņemšana un izlasīšana nav zināma. «Ievietots klienta kontā» nozīmē, ka kartīte ir pieejama kontā."
            ],
            [
                "При подтверждённой ошибке прочитайте причину и исправьте её. При частичном результате сначала отделите точно не отправленные сообщения от принятых и неизвестных. Если нужна новая отправка, выбирайте только тех, кому сообщение точно не отправлено, и проверьте актуальные согласия.",
                "For a confirmed failure, read and correct the cause. For a partial result, separate messages confirmed unsent from accepted and unknown ones. If another send is needed, select only recipients confirmed unsent and check current consent.",
                "Apstiprinātas kļūdas gadījumā izlasiet un novērsiet iemeslu. Daļēja iznākuma gadījumā atdaliet noteikti nenosūtītās ziņas no pieņemtajām un tām ar nezināmu iznākumu. Ja jāsūta vēlreiz, izvēlieties tikai saņēmējus, kuriem ziņa noteikti nav nosūtīta, un pārbaudiet piekrišanu."
            ],
            [
                "Если итог неизвестен или связь оборвалась, нажмите «Проверить в истории». Дождитесь ясного результата. Если непонятно, продолжается ли отправка, обратитесь к ответственному администратору. До этого новую отправку по той же аудитории не запускайте.",
                "If the outcome is unknown or the connection is lost, select Check in history. Wait for a clear outcome. Ask the administrator responsible for mailings if you cannot tell whether it is still running. Hold off on sending again to that audience.",
                "Ja iznākums nav zināms vai pārtrūka savienojums, nospiediet «Pārbaudīt vēsturē». Sagaidiet skaidru iznākumu. Ja nav saprotams, vai sūtīšana turpinās, vērsieties pie atbildīgā administratora. Līdz tam tai pašai auditorijai vēlreiz nesūtiet."
            ]
        ]
    ],
    [
        "scheduled",
        ["Запланированные рассылки", "Scheduled mailings", "Ieplānotās izsūtnes"],
        "scheduled",
        [
            [
                "Если расписание доступно, в «Когда отправить» выберите «Запланировать» — появятся дата и время. Проверьте аудиторию и каналы, задайте дату и время по Риге и подтвердите. Если осенью время встречается дважды, выберите первое или второе с указанным смещением UTC. Весной выберите время вне пропущенного часа.",
                "When scheduling is available, choose Schedule under When to send — the date and time fields appear. Check the audience and channels, set the Riga date and time, and confirm. When a time occurs twice in autumn, select the first or second occurrence by its UTC offset. In spring, choose a time outside the skipped hour.",
                "Ja plānošana ir pieejama, sadaļā «Kad sūtīt» izvēlieties «Ieplānot» — parādīsies datums un laiks. Pārbaudiet auditoriju un kanālus, norādiet Rīgas datumu un laiku un apstipriniet. Ja rudenī laiks atkārtojas, pēc UTC nobīdes izvēlieties pirmo vai otro reizi. Pavasarī izvēlieties laiku ārpus izlaistās stundas."
            ],
            [
                "Счётчики предварительные. К моменту запуска сервер заново определяет состав всей аудитории или сегмента и проверяет согласия, отписки и каналы. Ручной список сохраняет выбранные аккаунты и подписки.",
                "Counts are estimates. At send time the server recalculates the entire audience or segment and checks consent, unsubscribes and channels. A manual selection keeps the selected accounts and subscriptions.",
                "Skaits ir aptuvens. Sūtīšanas brīdī serveris atkārtoti atlasa visu auditoriju vai segmentu un pārbauda piekrišanu, atteikumus un kanālus. Manuālajā atlasē paliek izvēlētie konti un abonementi."
            ],
            [
                "Во вкладке «Запланированные» откройте рассылку. До начала выполнения можно изменить материалы или аудиторию, перенести, отменить или запросить запуск сейчас. При конфликте обновите данные и проверьте актуальные статус и время перед повторным действием.",
                "Open the mailing under Scheduled. Before execution begins you can edit the content or audience, reschedule, cancel or request Send now. If changes conflict, reload and check the current status and time before trying again.",
                "Cilnē «Ieplānotās» atveriet izsūtni. Pirms izpildes sākuma varat mainīt saturu vai auditoriju, pārcelt, atcelt vai pieprasīt tūlītēju sūtīšanu. Ja radies konflikts, atjauniniet datus un pārbaudiet statusu un laiku."
            ],
            [
                "После запуска проверьте фактический результат в «Истории». После 30 минут опоздания рассылка становится пропущенной. Проверьте причину перед переносом или ручным запуском. При частичном результате сверяйте итоги по каналам. При неизвестном результате обратитесь к ответственному администратору до повторной отправки.",
                "After execution, check the actual outcome in History. When a mailing is over 30 minutes late it is marked Missed. Check the reason before rescheduling or requesting Send now. For a partial result, check the totals by channel. For an unknown outcome, contact the administrator responsible for mailings before sending again.",
                "Pēc izpildes sadaļā «Vēsture» pārbaudiet faktisko iznākumu. Ja kavējums pārsniedz 30 minūtes, izsūtne tiek atzīmēta kā nokavēta. Pirms pārcelšanas vai tūlītējas sūtīšanas pārbaudiet iemeslu. Daļēja iznākuma gadījumā pārbaudiet rezultātu pa kanāliem. Ja iznākums nav zināms, pirms atkārtotas sūtīšanas sazinieties ar atbildīgo administratoru."
            ]
        ]
    ],
] as const;

const captions = {
    "marketing": [
        "1. Вид рассылки. 2. Получатели: все подписчики и их число.",
        "1. Mailing type. 2. Recipients: all subscribers and their count.",
        "1. Izsūtnes veids. 2. Saņēmēji: visi abonenti un viņu skaits."
    ],
    "service": [
        "1. Тип уведомления. 2. Канал доставки. 3. Выбор клиентов.",
        "1. Notice type. 2. Channel. 3. Customer selection.",
        "1. Paziņojuma veids. 2. Kanāls. 3. Klientu atlase."
    ],
    "editor": [
        "1. Кнопка «Предпросмотр». 2. Переключатель «Компьютер / Телефон». 3. Письмо в предпросмотре.",
        "1. Preview button. 2. Desktop / Mobile switch. 3. Letter preview.",
        "1. Poga «Priekšskatījums». 2. Pārslēgs «Dators / Tālrunis». 3. Vēstules priekšskatījums."
    ],
    "test": [
        "1. Разрешённый адрес. 2. Кнопка отправки теста.",
        "1. Approved address. 2. Send the test.",
        "1. Atļautā adrese. 2. Poga «Nosūtīt testu»."
    ],
    "drafts": [
        "1. Вкладки «Черновики» и «Шаблоны». 2. Возврат к черновику.",
        "1. Drafts and Templates. 2. Reopen a draft.",
        "1. «Melnraksti» un «Veidnes». 2. Atvērt melnrakstu."
    ],
    "history": [
        "1. Основной итог. 2. Сохранённое письмо. 3. Технические подробности — по кнопке «Подробнее».",
        "1. Main result. 2. Saved letter. 3. More details button.",
        "1. Galvenais iznākums. 2. Saglabātā vēstule. 3. Tehniskās detaļas — ar pogu «Sīkāk»."
    ],
    "scheduled": [
        "Время по Риге, оценка аудитории и действия до запуска.",
        "Riga time, audience estimate and actions available before execution.",
        "Rīgas laiks, auditorijas aplēse un darbības pirms izpildes."
    ]
} as const;

const labels = {
    "title": [
        "Рассылки. Руководство администратора",
        "Mailings. Administrator guide",
        "Izsūtnes. Administratora rokasgrāmata"
    ],
    "memoTitle": [
        "Рассылки. Краткая памятка",
        "Mailings. Quick checklist",
        "Izsūtnes. Īsā atgādne"
    ],
    "downloadGuide": [
        "Скачать руководство",
        "Download the guide",
        "Lejupielādēt rokasgrāmatu"
    ],
    "downloadMemo": [
        "Скачать памятку",
        "Download the checklist",
        "Lejupielādēt atgādni"
    ],
    "back": [
        "К рассылкам",
        "Back to mailings",
        "Atpakaļ uz izsūtnēm"
    ],
    "contents": [
        "Содержание",
        "Contents",
        "Saturs"
    ],
    "exampleData": [
        "На снимках вымышленные данные.",
        "Screenshots use sample data.",
        "Ekrānattēlos izmantoti izdomāti dati."
    ],
    "intro": [
        "Два рабочих сценария от выбора получателей до проверки результата.",
        "Two workflows from selecting recipients to checking the outcome.",
        "Divi darba scenāriji no saņēmēju atlases līdz rezultāta pārbaudei."
    ]
} as const;

const memo = [
    [
        [
            "Подготовьте",
            "Prepare",
            "Sagatavojiet"
        ],
        [
            [
                "Выберите рекламную рассылку для акций и новинок. Для информации о заказах и работе магазина используйте служебное уведомление.",
                "Use marketing for offers and new products. Use a service notice for orders or shop operation updates.",
                "Akcijām un jaunumiem izvēlieties reklāmas izsūtni. Pasūtījumu vai veikala darba ziņām izvēlieties servisa paziņojumu."
            ],
            [
                "Выберите аудиторию и каналы. Для рекламы проверьте согласия и исключения. Для служебного уведомления проверьте, кому действительно нужна информация.",
                "Choose the audience and channels. For marketing, check consent and exclusions. For a service notice, select only affected customers.",
                "Izvēlieties auditoriju un kanālus. Reklāmai pārbaudiet piekrišanu un izņēmumus. Servisa ziņai atlasiet tikai skartos klientus."
            ]
        ]
    ],
    [
        [
            "Проверьте",
            "Review",
            "Pārbaudiet"
        ],
        [
            [
                "Сверьте тему, строку рядом с темой, текст, изображение, ссылки и кнопку. Описание изображения берётся из темы, при необходимости измените его в «Дополнительных настройках». В «Предпросмотре» посмотрите вид на компьютере и телефоне. Отдельно проверьте карточку кабинета.",
                "Review the subject, preview line, text, image, links and button. The image description comes from the subject; change it under More settings if needed. In Preview, check the desktop and mobile view. Review the account card separately.",
                "Pārbaudiet tēmu, tekstu blakus tēmai, vēstuli, attēlu, saites un pogu. Attēla apraksts tiek ņemts no tēmas; ja vajag, mainiet to sadaļā «Papildu iestatījumi». «Priekšskatījumā» apskatiet skatu datorā un tālrunī. Atsevišķi pārbaudiet konta kartīti."
            ],
            [
                "Черновик сохраняется сам. Отправьте «Тестовое письмо» на разрешённый адрес и проверьте ящик. Если адреса нет, обратитесь к ответственному администратору.",
                "The draft saves itself. Send a Test letter to an approved address and check the mailbox. If no address is assigned, ask the administrator responsible for mailings.",
                "Melnraksts saglabājas pats. Nosūtiet «Testa vēstule» uz atļautu adresi un pārbaudiet pastkastīti. Ja adreses nav, sazinieties ar atbildīgo administratoru."
            ]
        ]
    ],
    [
        [
            "Отправьте",
            "Send",
            "Nosūtiet"
        ],
        [
            [
                "Сверьте число получателей, писем и карточек. Подтвердите отправку один раз. В «Истории» проверьте итог по каналам. Принятое почтовой службой письмо ещё не означает, что клиент его получил или прочёл.",
                "Check the recipient, email and card counts. Confirm once. Review results by channel in History. Acceptance by the mail service leaves receipt and reading unconfirmed.",
                "Pārbaudiet saņēmēju, vēstuļu un kartīšu skaitu. Apstipriniet vienreiz. Sadaļā «Vēsture» pārbaudiet rezultātu pa kanāliem. Pasta pakalpojuma pieņemta vēstule vēl neapstiprina saņemšanu vai izlasīšanu."
            ],
            [
                "Для отправки позже выберите «Запланировать» и задайте время по Риге. До запуска изменения доступны во вкладке «Запланированные». При статусе «Пропущена» проверьте расписание перед новым решением.",
                "For later delivery, choose Schedule and set the time in Riga. Change the mailing under Scheduled before execution. If marked Missed, check the schedule before deciding what to do.",
                "Vēlākai sūtīšanai izvēlieties «Ieplānot» un norādiet Rīgas laiku. Pirms izpildes veiciet izmaiņas cilnē «Ieplānotās». Ja izsūtne nokavēta, pārbaudiet grafiku pirms lēmuma."
            ]
        ]
    ],
    [
        [
            "Если что-то пошло не так",
            "If something goes wrong",
            "Ja kaut kas neizdodas"
        ],
        [
            [
                "Ошибка до отправки — исправьте указанное поле или сохраните черновик. Частичный результат — проверьте, какие сообщения точно не ушли.",
                "Error before sending: fix the indicated field or save the draft. Partial result: identify the messages confirmed unsent.",
                "Kļūda pirms sūtīšanas: izlabojiet norādīto lauku vai saglabājiet melnrakstu. Daļējs iznākums: noskaidrojiet, kuras ziņas noteikti nav nosūtītas."
            ],
            [
                "Неизвестный исход — нажмите «Проверить в истории» и пока не повторяйте отправку. При сомнении обратитесь к ответственному администратору.",
                "Unknown outcome: select Check in history and wait before sending again. If unsure, ask the administrator responsible for mailings.",
                "Nezināms iznākums: nospiediet «Pārbaudīt vēsturē» un nogaidiet. Ja ir šaubas, sazinieties ar atbildīgo administratoru."
            ]
        ]
    ]
] as const;

type GuideGroup = { title: string; steps: string[] };
type MailingGuide = Record<keyof typeof labels, string> & {
    sections: (GuideGroup & {
        id: string;
        figure: { id: string; src: string; caption: string } | null;
    })[];
    memo: GuideGroup[];
};

export function mailingGuide(lang: Language): MailingGuide {
    const index = lang === 'ru' ? 0 : lang === 'en' ? 1 : 2;
    return {
        title: labels.title[index], memoTitle: labels.memoTitle[index], intro: labels.intro[index],
        downloadGuide: labels.downloadGuide[index], downloadMemo: labels.downloadMemo[index],
        back: labels.back[index], contents: labels.contents[index], exampleData: labels.exampleData[index],
        sections: guideSections.map(([id, title, screen, steps]) => ({
            id, title: title[index], steps: steps.map(step => step[index]),
            figure: screen ? { id: screen, src: `/mailings-guide/${lang}/${screen}.jpg`, caption: captions[screen][index] } : null,
        })),
        memo: memo.map(([title, steps]) => ({ title: title[index], steps: steps.map(step => step[index]) })),
    };
}
