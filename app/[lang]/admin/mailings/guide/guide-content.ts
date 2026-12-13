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
                "Для email выберите все доступные адреса, отдельный сегмент, ручной список или подписчиков без аккаунта. Для примера выберите «Сегмент клиентов» и нужную группу. Сверьте число подходящих адресов. Если нужны карточки в кабинете, выберите клиентов с аккаунтом и подходящие каналы.",
                "For email, choose all eligible addresses, a customer segment, individual addresses or subscribers without accounts. For the example, select Customer segment and the relevant group. Check the eligible count. To include account cards, choose customers with accounts and the appropriate channels.",
                "E-pastam atlasiet visas piemērotās adreses, klientu segmentu, atsevišķas adreses vai abonentus bez konta. Piemērā izvēlieties «Klientu segments» un vajadzīgo grupu. Pārbaudiet piemēroto adrešu skaitu. Ja vajadzīgas kartītes kontā, izvēlieties klientus ar kontu un atbilstošos kanālus."
            ],
            [
                "Введите тему и строку рядом с темой. Добавьте приветствие с {first_name}, фото подборки, ссылку на описание и кнопку «Открыть каталог». В предпросмотре проверьте письмо на двух ширинах и отправьте тест на разрешённый адрес.",
                "Enter the subject and preview text. Add a greeting with {first_name}, an image of the selection, a text link and a “Browse the catalogue” button. Check both preview widths and send a test to an approved address.",
                "Ievadiet tēmu un tekstu blakus tēmai. Pievienojiet sveicienu ar {first_name}, izlases attēlu, teksta saiti un pogu «Atvērt katalogu». Pārbaudiet abus priekšskatījuma platumus un nosūtiet testa vēstuli uz atļautu adresi."
            ],
            [
                "После проверки теста ещё раз сверяйте аудиторию, каналы и итоговое число сообщений. Нажмите «Отправить» и подтвердите один раз. Откройте «Историю» и проверьте итог по каждому каналу.",
                "After checking the test, review the audience, channels and final counts. Select Send and confirm once. Open History and check the outcome for each channel.",
                "Pēc testa vēlreiz pārbaudiet auditoriju, kanālus un ziņu skaitu. Nospiediet «Nosūtīt» un apstipriniet vienreiz. Atveriet «Vēsture» un pārbaudiet iznākumu katrā kanālā."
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
                "Заполните письмо и отдельно заголовок и текст карточки. Для карточки используйте ссылку на страницу магазина и обычный текст без переменных. Проверьте предпросмотр карточки, а для email отправьте тест на разрешённый адрес.",
                "Fill in the email and, separately, the account card title and message. Use a shop page link and plain text without variables in the card. Check the card preview and use an approved address to test the email.",
                "Aizpildiet vēstuli un atsevišķi kartītes virsrakstu un tekstu. Kartītē izmantojiet veikala lapas saiti un tekstu bez mainīgajiem. Pārbaudiet kartītes priekšskatījumu, bet e-pastu pārbaudiet ar atļautu testa adresi."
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
                "Заполните тему и короткую строку рядом с темой. В тексте можно выделять слова жирным, делать списки и добавлять ссылки. Блоки письма перемещаются стрелками или перетаскиванием.",
                "Enter a subject and a short preview line. Format text with bold, lists and links. Reorder blocks with the arrows or by dragging.",
                "Ievadiet tēmu un īsu tekstu blakus tēmai. Tekstu var izcelt treknrakstā, veidot sarakstus un pievienot saites. Blokus var pārkārtot ar bultiņām vai velkot."
            ],
            [
                "Добавьте изображение JPEG или PNG до 1 МБ или выберите уже загруженное. Укажите короткое описание изображения. Для кнопки укажите понятный текст и адрес. Ссылки начинаются с https:// или с пути страницы магазина, например /lv/catalog.",
                "Upload a JPEG or PNG up to 1 MB or choose an uploaded image. Add a short image description. Give each button a clear label and destination. Use an https:// link or a shop path such as /lv/catalog.",
                "Augšupielādējiet JPEG vai PNG līdz 1 MB vai izvēlieties jau augšupielādētu attēlu. Pievienojiet īsu attēla aprakstu. Pogai norādiet skaidru tekstu un adresi. Izmantojiet https:// saiti vai veikala ceļu, piemēram, /lv/catalog."
            ],
            [
                "В теме, строке рядом с темой и тексте работают {first_name}, {last_name} и {email}. Например, «Привет, {first_name}!» станет «Привет, Анна!». В предпросмотре данные вымышленные. Переключите «Компьютер» и «Мобильная ширина», проверьте порядок, текст, ссылки и кнопку.",
                "Use {first_name}, {last_name} and {email} in the subject, preview line and body. For example, “Hello, {first_name}!” becomes “Hello, Anna!”. The preview uses sample values. Switch between Desktop and Mobile width and check the order, text, links and button.",
                "Tēmā, tekstā blakus tēmai un vēstules tekstā izmantojiet {first_name}, {last_name} un {email}. Piemēram, «Sveiki, {first_name}!» kļūs par «Sveiki, Anna!». Priekšskatījumā redzamas parauga vērtības. Pārslēdziet «Dators» un «Mobilais platums», pārbaudiet secību, tekstu, saites un pogu."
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
                "В строке заполненного черновика нажмите «Отправить тестовое письмо», выберите один разрешённый адрес и нажмите «Отправить тест». Проверьте входящие и спам, тему с пометкой «[Тест]», строку рядом с темой, изображение, ссылки и кнопку.",
                "In the draft bar, select Send a test letter, choose one approved address and select Send the test. Check the inbox and spam folder, the subject marked “[Тест]”, the preview line, image, links and button.",
                "Melnraksta joslā izvēlieties «Nosūtīt testa vēstuli», atlasiet vienu atļautu adresi un nospiediet «Nosūtīt testu». Pārbaudiet iesūtni un mēstules, tēmu ar atzīmi «[Тест]», tekstu blakus tēmai, attēlu, saites un pogu."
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
                "Назовите черновик. Дождитесь отметки «Сохранено» или нажмите «Сохранить черновик». Позже откройте нужную запись в «Черновиках». При конфликте откройте сохранённую версию либо сохраните свои правки как отдельную копию.",
                "Name the draft. Wait for Saved or select Save draft. Open it later from Drafts. If someone saved changes first, open the saved version or keep your edits in a separate copy.",
                "Nosauciet melnrakstu. Sagaidiet atzīmi «Saglabāts» vai nospiediet «Saglabāt melnrakstu». Vēlāk atveriet to sadaļā «Melnraksti». Konflikta gadījumā atveriet saglabāto versiju vai saglabājiet savas izmaiņas atsevišķā kopijā."
            ],
            [
                "Создайте заготовку во вкладке «Шаблоны» или нажмите «Сохранить как шаблон» в черновике. «Создать рассылку» из шаблона открывает самостоятельную копию. Выберите получателей и при необходимости добавьте вложения заново.",
                "Create reusable content in Templates or select Save as template in a draft. Create a mailing from a template opens an independent copy. Choose recipients and add any attachments again.",
                "Izveidojiet sagatavi sadaļā «Veidnes» vai melnrakstā nospiediet «Saglabāt kā veidni». «Izveidot izsūtni» no veidnes atver neatkarīgu kopiju. Atlasiet saņēmējus un vajadzības gadījumā atkārtoti pievienojiet pielikumus."
            ],
            [
                "Для копии прошедшей рассылки откройте «История → Детали → Создать черновик». В ней получателей выбирают заново. При «Дублировать» из «Черновиков» аудитория может перенестись. Прочитайте сообщение о переносе и сверьте аудиторию и каналы перед отправкой.",
                "To copy a past mailing, open History → Details → Create a draft. Choose recipients again. Duplicate in Drafts may carry the audience over. Read the notice and check the audience and channels before sending.",
                "Lai kopētu iepriekšēju izsūtni, atveriet «Vēsture → Detaļas → Izveidot melnrakstu». Atlasiet saņēmējus no jauna. Izvēloties «Dublēt» sadaļā «Melnraksti», auditorija var tikt pārnesta. Izlasiet paziņojumu un pārbaudiet auditoriju un kanālus pirms sūtīšanas."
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
                "Откройте «История». Найдите рассылку по теме, автору или дате и нажмите «Детали». Там видны счётчики по каналам и сохранённый вид письма. Для старых отправок есть архив с доступными счётчиками.",
                "Open History. Search by subject, author or date and select Details. Review the channel counts and saved view of the letter. For older sends, the archive shows the counts that are available.",
                "Atveriet «Vēsture». Meklējiet pēc tēmas, autora vai datuma un nospiediet «Detaļas». Pārbaudiet kanālu skaitītājus un saglabāto vēstules skatu. Vecākām izsūtnēm arhīvā ir pieejamie skaitītāji."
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
                "Если расписание доступно, выберите «Запланировать» в редакторе рекламы или служебного уведомления. Проверьте аудиторию и каналы, задайте дату и время по Риге и подтвердите. Если осенью время встречается дважды, выберите первое или второе с указанным смещением UTC. Весной выберите время вне пропущенного часа.",
                "When scheduling is available, choose Schedule in the marketing or service editor. Check the audience and channels, set the Riga date and time, and confirm. When a time occurs twice in autumn, select the first or second occurrence by its UTC offset. In spring, choose a time outside the skipped hour.",
                "Ja plānošana ir pieejama, reklāmas vai servisa paziņojuma redaktorā izvēlieties «Ieplānot». Pārbaudiet auditoriju un kanālus, norādiet Rīgas datumu un laiku un apstipriniet. Ja rudenī laiks atkārtojas, pēc UTC nobīdes izvēlieties pirmo vai otro reizi. Pavasarī izvēlieties laiku ārpus izlaistās stundas."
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
        "1. Вид рассылки. 2. Выбор аудитории.",
        "1. Mailing type. 2. Audience selection.",
        "1. Izsūtnes veids. 2. Auditorijas izvēle."
    ],
    "service": [
        "1. Тип уведомления. 2. Канал доставки. 3. Выбор клиентов.",
        "1. Notice type. 2. Channel. 3. Customer selection.",
        "1. Paziņojuma veids. 2. Kanāls. 3. Klientu atlase."
    ],
    "editor": [
        "1. Пример подстановки. 2. Переключатель ширины. 3. Письмо в предпросмотре.",
        "1. Example values. 2. Width switch. 3. Letter preview.",
        "1. Parauga vērtības. 2. Platuma pārslēgs. 3. Vēstules priekšskatījums."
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
        "1. Итоги по каналам. 2. Сохранённое письмо.",
        "1. Results by channel. 2. Saved letter.",
        "1. Rezultāti pa kanāliem. 2. Saglabātā vēstule."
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
                "Сверьте тему, строку рядом с темой, текст, переменные, изображение, ссылки и кнопку. Посмотрите компьютерную и мобильную версии. Отдельно проверьте карточку кабинета.",
                "Review the subject, preview line, text, variables, image, links and button. Check both desktop and mobile widths. Review the account card separately.",
                "Pārbaudiet tēmu, tekstu blakus tēmai, vēstuli, mainīgos, attēlu, saites un pogu. Apskatiet datora un mobilā tālruņa platumu. Atsevišķi pārbaudiet konta kartīti."
            ],
            [
                "Дождитесь сохранения черновика. Отправьте тест на разрешённый адрес и проверьте ящик. Если адреса нет, обратитесь к ответственному администратору.",
                "Wait for the draft to save. Send a test to an approved address and check the mailbox. If no address is assigned, ask the administrator responsible for mailings.",
                "Sagaidiet melnraksta saglabāšanu. Nosūtiet testu uz atļautu adresi un pārbaudiet pastkastīti. Ja adreses nav, sazinieties ar atbildīgo administratoru."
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
                "Сверьте число писем и карточек. Подтвердите отправку один раз. В «Истории» проверьте итог по каналам. Принятое почтовой службой письмо ещё не означает, что клиент его получил или прочёл.",
                "Check the email and card counts. Confirm once. Review results by channel in History. Acceptance by the mail service leaves receipt and reading unconfirmed.",
                "Pārbaudiet vēstuļu un kartīšu skaitu. Apstipriniet vienreiz. Sadaļā «Vēsture» pārbaudiet rezultātu pa kanāliem. Pasta pakalpojuma pieņemta vēstule vēl neapstiprina saņemšanu vai izlasīšanu."
            ],
            [
                "Для отправки позже задайте время по Риге. До запуска изменения доступны во вкладке «Запланированные». При статусе «Пропущена» проверьте расписание перед новым решением.",
                "For later delivery, set the time in Riga. Change the mailing under Scheduled before execution. If marked Missed, check the schedule before deciding what to do.",
                "Vēlākai sūtīšanai norādiet Rīgas laiku. Pirms izpildes veiciet izmaiņas cilnē «Ieplānotās». Ja izsūtne nokavēta, pārbaudiet grafiku pirms lēmuma."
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
