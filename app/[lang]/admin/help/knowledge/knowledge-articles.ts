export type KnowledgeArticle = {
    icon: string;
    title: string;
    description: string;
    href: string;
    linkLabel: string;
};

const articles: KnowledgeArticle[] = [
    {
        icon: '📦',
        title: 'Управление каталогом',
        description:
            'Добавляйте товары, редактируйте карточки, цены и остатки, ищите по каталогу и переключайтесь между карточками и таблицей. В таблице цену и остаток можно изменить прямо в строке. Удалённые товары сначала попадают в архив, откуда их можно восстановить или удалить окончательно.',
        href: '/admin/products',
        linkLabel: 'Открыть каталог',
    },
    {
        icon: '🔍',
        title: 'Дубликаты товаров',
        description:
            'Автоматический поиск товаров с одинаковым названием или SKU — помогает навести порядок после нескольких импортов. Результаты сгруппированы, каждый дубликат открывается прямо в редакторе.',
        href: '/admin/products/duplicates',
        linkLabel: 'Найти дубликаты',
    },
    {
        icon: '🛒',
        title: 'Работа с заказами',
        description:
            'Ищите и фильтруйте заказы, открывайте состав и данные доставки, меняйте статус одного или нескольких заказов. Здесь же доступны печать, счёт, возврат, отмена и экспорт заказов или уникальных клиентов в CSV. Заказ по телефону можно оформить через кнопку «Создать заказ».',
        href: '/admin/orders',
        linkLabel: 'Открыть заказы',
    },
    {
        icon: '👤',
        title: 'Профиль клиента',
        description:
            'Из сегментов можно перейти в профиль покупателя и посмотреть контакты, историю заказов, возвраты, сумму покупок, средний чек и популярные товары. Отдельные разделы содержат список аккаунтов и общую историю клиентов.',
        href: '/admin/customers/segments',
        linkLabel: 'Сегменты клиентов',
    },
    {
        icon: '📊',
        title: 'Аналитика: ABC и когорты',
        description:
            'ABC-анализ: товары автоматически делятся на группы A (80% выручки), B и C — помогает понять что держать в запасе. Когортный анализ: retention клиентов по месяцу первой покупки. SEO-отчёт: товары без metaTitle, metaDescription или изображения.',
        href: '/admin/analytics',
        linkLabel: 'Открыть аналитику',
    },
    {
        icon: '📈',
        title: 'Аналитика продаж',
        description:
            'Выручка по дням, заказы по периодам, средний чек. Отдельный раздел: топ-10 товаров по выручке, топ бренды, динамика продаж по категориям в виде stacked bar chart. Переключение между выручкой и количеством.',
        href: '/admin/sales/analytics',
        linkLabel: 'Аналитика продаж',
    },
    {
        icon: '🏷️',
        title: 'Промокоды и скидки',
        description:
            'Создавайте и редактируйте купоны, задавайте размер скидки, минимальную сумму, срок действия и лимит использований. Перед публикацией проверьте условия и активность купона в списке.',
        href: '/admin/marketing/discounts',
        linkLabel: 'Открыть скидки',
    },
    {
        icon: '📧',
        title: 'Сегменты клиентов',
        description:
            'Группы клиентов по заказам и выручке: VIP, постоянные, новые, неактивные. Кнопка «Создать рассылку для сегмента» открывает раздел «Рассылки» с уже выбранным сегментом.',
        href: '/admin/customers/segments',
        linkLabel: 'Открыть сегменты',
    },
    {
        icon: '⭐',
        title: 'Бонусная программа',
        description:
            'Настройка процента начисления бонусов с каждой покупки и максимального процента оплаты бонусами. Устанавливается минимальная сумма заказа для начисления. Программу можно включить или отключить.',
        href: '/admin/bonus',
        linkLabel: 'Открыть настройки',
    },
    {
        icon: '✍️',
        title: 'Управление блогом',
        description:
            'Создавайте и редактируйте статьи, заполняйте заголовок, анонс, содержимое, обложку и SEO-поля для русского, английского и латышского языков. Публикацию можно сохранить как черновик.',
        href: '/admin/blog',
        linkLabel: 'Открыть блог',
    },
    {
        icon: '🖼️',
        title: 'Медиа-библиотека',
        description:
            'Загрузка и управление изображениями. Bulk-выбор и массовое удаление. Информация о том, в скольких товарах используется каждый файл. Кнопка «Заменить файл» перезаписывает изображение с тем же путём — все ссылки обновляются автоматически.',
        href: '/admin/content/media',
        linkLabel: 'Открыть медиатеку',
    },
    {
        icon: '🤝',
        title: 'B2B заявки (RFQ)',
        description:
            'Обработка запросов на котировку от корпоративных клиентов. Укажите цену, условия и срок действия предложения. Каждое действие фиксируется в таймлайне заявки — видно когда создана, когда отправлена котировка, когда принята или отклонена.',
        href: '/admin/rfq',
        linkLabel: 'Открыть RFQ',
    },
    {
        icon: '📋',
        title: 'Импорт / Экспорт',
        description:
            'Экспортируйте текущий каталог в CSV, меняйте данные в таблице и загружайте файл обратно. Обязательный предпросмотр показывает для каждой строки действие: создать, обновить, пропустить или ошибка. Заказы и список уникальных клиентов экспортируются отдельно в разделе «Заказы».',
        href: '/admin/import',
        linkLabel: 'Открыть импорт',
    },
    {
        icon: '🔎',
        title: 'Глобальный поиск',
        description:
            'Нажмите Ctrl+K (или ⌘K) на любой странице админки, чтобы открыть быстрый поиск. Он ищет товары, заказы, клиентов и разделы админки; Enter открывает выбранный результат.',
        href: '/admin',
        linkLabel: 'На главную',
    },
    {
        icon: '🔐',
        title: 'Лог действий администраторов',
        description:
            'Фиксирует кто и когда изменил статус заказа, цену товара, создал промокод, поменял статус возврата. Для каждого события — значения «до» и «после». Экспорт в CSV. Находится в разделе Система.',
        href: '/admin/system/admin-log',
        linkLabel: 'Открыть лог',
    },
    {
        icon: '💾',
        title: 'Резервное копирование',
        description:
            'Скачивайте экспорт файловых настроек магазина (блог, контент сайта, баннеры, промокоды, настройки доставки) в JSON. Автоматическое восстановление из файла отключено — здесь можно только проверить состав выбранного файла; фактическое восстановление выполняется вручную в рамках техобслуживания. Заказы, пользователи, счета и товары из PostgreSQL сюда не входят.',
        href: '/admin/system/backup',
        linkLabel: 'Открыть Backup',
    },
    {
        icon: '🔔',
        title: 'Рассылки',
        description:
            'Единое место ручных рассылок (Маркетинг → Рассылки). «Рекламная рассылка» — только тем, кто согласился на рекламу: подписчикам, в том числе без аккаунта (вся аудитория, сегмент или выбранные адреса, только email), или клиентам с аккаунтом (email и/или личный кабинет, вложения); способ отправки выбирается автоматически по аудитории. «Служебное уведомление» — о заказах, аккаунте, работе магазина, клиентам с аккаунтом по их настройкам; не для рекламы. Письмо собирается в общем редакторе (текст, изображения, кнопки, переменные {first_name}, {last_name}, {email}); для кабинета — отдельный текст без переменных. Выбор канала только сужает доставку. Перед отправкой проверьте число писем и карточек и предпросмотр. Начатая рассылка сохраняется как черновик автоматически (вкладка «Черновики»); готовые письма можно хранить как шаблоны (вкладка «Шаблоны») — без получателей и вложений. Рассылку с частичным или неизвестным результатом автоматически не повторяют: только копией с новым выбором получателей. Подробности — «Справка» в самом центре рассылок.',
        href: '/admin/mailings',
        linkLabel: 'Открыть рассылки',
    },
    {
        icon: '📇',
        title: 'Карты клиентов',
        description:
            'Управление B2B компаниями: добавление, редактирование реквизитов, выдача клиентской карты с уникальным кодом. Клиент вводит код при регистрации → заявка попадает в раздел «Заявки на доступ» → администратор назначает роль и одобряет. Можно включить workflow обязательного одобрения заказов для компании. PDF карточки формируется и скачивается прямо в интерфейсе.',
        href: '/admin/client-barcodes',
        linkLabel: 'Открыть карты',
    },
    {
        icon: '⭐',
        title: 'Модерация отзывов',
        description:
            'Просмотр всех отзывов покупателей с фильтрацией по товару, рейтингу и статусу. Каждый отзыв можно скрыть (не отображается на сайте) или снова опубликовать. Скрытые отзывы не удаляются — их можно восстановить в любой момент. Статистика рейтингов обновляется автоматически.',
        href: '/admin/reviews',
        linkLabel: 'Открыть отзывы',
    },
    {
        icon: '🔄',
        title: 'Возвраты и отмены',
        description:
            'Обработка заявок на возврат от клиентов. Статусы: новая → в обработке → одобрена / отклонена. Каждое изменение статуса фиксируется с временной меткой. Можно добавить комментарий менеджера — клиент увидит его в своём кабинете. Фильтрация по дате, статусу и сумме.',
        href: '/admin/returns',
        linkLabel: 'Открыть возвраты',
    },
    {
        icon: '⚡',
        title: 'Алерты остатков',
        description:
            'Настройка порогов для уведомлений о низком остатке. Когда количество товара опускается до заданного значения — система создаёт алерт. На дашборде администратора сразу виден счётчик товаров требующих внимания. Помогает не допустить ситуации «товар в каталоге, но склад пуст».',
        href: '/admin/stock-alerts',
        linkLabel: 'Открыть алерты',
    },
    {
        icon: '💰',
        title: 'Массовое обновление цен',
        description:
            'Изменение цен сразу по категории, бренду или вручную выбранным товарам. Операции: увеличить/уменьшить на %, установить фиксированную цену, округлить до ближайшего значения. Перед применением — предпросмотр изменений. Незаменимо при сезонных переоценках или изменении курса валют.',
        href: '/admin/products/bulk-price',
        linkLabel: 'Открыть массовые цены',
    },
    {
        icon: '📣',
        title: 'Промо-кампании',
        description:
            'Создание маркетинговых кампаний с привязкой к категориям товаров. Задайте название, период действия и целевые категории. Кампании отображаются в аналитике промо — можно видеть какие из них приносят больше заказов. Используются совместно с промокодами для комплексных акций.',
        href: '/admin/marketing/campaigns',
        linkLabel: 'Открыть кампании',
    },
    {
        icon: '✉️',
        title: 'Email-шаблоны',
        description:
            'Редактируйте тему и HTML транзакционных писем. Доступные для выбранного шаблона переменные записываются в двойных фигурных скобках, например {{firstName}}; вкладка «Предпросмотр» подставляет тестовые значения перед сохранением.',
        href: '/admin/config/email-templates',
        linkLabel: 'Открыть шаблоны',
    },
    {
        icon: '📄',
        title: 'Страницы сайта',
        description:
            'Изменяйте зарегистрированные тексты и изображения сайта отдельно для RU, EN и LV. Поля сгруппированы по страницам; изменённое значение можно сбросить к базовому. Раздел редактирует только элементы, внесённые в реестр контента.',
        href: '/admin/content',
        linkLabel: 'Открыть страницы',
    },
    {
        icon: '🖼️',
        title: 'Баннеры',
        description:
            'Управление баннерами на главной странице: заголовок, подпись, изображение, ссылка, текст и стиль кнопки, цвета. Активность каждого баннера включается и выключается отдельно, порядок меняется кнопками «выше/ниже».',
        href: '/admin/content/banners',
        linkLabel: 'Открыть баннеры',
    },
    {
        icon: '🗂️',
        title: 'Категории и бренды',
        description:
            'Управляйте структурой категорий, их переводами и состоянием, а также карточками брендов. Перед удалением категории проверьте связанные товары; удалённые категории можно просмотреть в отдельном блоке.',
        href: '/admin/categories',
        linkLabel: 'Открыть категории',
    },
    {
        icon: '🚚',
        title: 'Доставка, локализация и цены B2B',
        description:
            'В конфигурации настраиваются способы доставки и оплаты, параметры локализации. Группы B2B-цен пока можно только создавать и редактировать здесь — на фактические цены в каталоге и чекауте они не влияют. После изменения доставки или оплаты проверьте результат на тестовом сценарии оформления заказа с подходящим аккаунтом.',
        href: '/admin/config/shipping',
        linkLabel: 'Открыть доставку',
    },
    {
        icon: '🧾',
        title: 'Системные логи',
        description:
            'Журнал действий показывает изменения, сделанные администраторами, а системные логи помогают разбирать ошибки и служебные события. Для проверки конкретного изменения используйте журнал действий, для технической диагностики — системные логи.',
        href: '/admin/system/logs',
        linkLabel: 'Открыть системные логи',
    },
];

type ArticleTranslation = Pick<KnowledgeArticle, 'title' | 'description' | 'linkLabel'>;

const articlesEn: ArticleTranslation[] = [
    [
        'Catalog management',
        'Add and edit products, prices, inventory, images, specifications, and SEO. Deleted products first move to the archive, where they can be restored or permanently removed.',
        'Open catalog',
    ],
    [
        'Duplicate products',
        'Find products with matching names or SKUs after imports. Results are grouped and each duplicate opens directly in the editor.',
        'Find duplicates',
    ],
    [
        'Working with orders',
        'Search and filter orders, review delivery details, change statuses, print documents, issue refunds, and export orders or customers to CSV.',
        'Open orders',
    ],
    [
        'Customer profile',
        'Review customer contacts, order and return history, total spending, average order value, and popular products.',
        'Customer segments',
    ],
    [
        'Analytics: ABC and cohorts',
        'Use ABC analysis to identify key revenue products, cohort analysis to track retention, and the SEO report to find incomplete product cards.',
        'Open analytics',
    ],
    [
        'Sales analytics',
        'Track daily revenue, orders, average order value, top products and brands, and category sales trends.',
        'Open sales analytics',
    ],
    [
        'Promo codes and discounts',
        'Create coupons and configure the discount, minimum order, expiry date, usage limit, and active status.',
        'Open discounts',
    ],
    [
        'Customer segments',
        'Customer groups by orders and revenue: VIP, regular, new, inactive. «Create a mailing for the segment» opens Mailings with the segment already selected.',
        'Open segments',
    ],
    [
        'Bonus program',
        'Configure the bonus earning rate, maximum bonus payment share, and minimum eligible order amount.',
        'Open settings',
    ],
    [
        'Blog management',
        'Create multilingual articles with titles, summaries, content, cover images, SEO fields, and draft publishing.',
        'Open blog',
    ],
    [
        'Media library',
        'Upload, replace, select, and delete images in bulk, and see which products use each file.',
        'Open media library',
    ],
    [
        'B2B requests (RFQ)',
        'Process quote requests, enter prices, terms and expiry dates, and follow every status change in the request timeline.',
        'Open RFQ',
    ],
    [
        'Import / Export',
        'Export the catalog to CSV, edit it, then preview every create, update, skip, or error action before importing.',
        'Open import',
    ],
    [
        'Global search',
        'Press Ctrl+K or ⌘K anywhere in admin to quickly find products, orders, customers, and sections.',
        'Go to dashboard',
    ],
    [
        'Administrator activity log',
        'See who changed an order, product, coupon, or return, including the values before and after each action.',
        'Open activity log',
    ],
    [
        'Backup and restore',
        'Download a JSON export of file-based store settings (blog, site content, banners, promo codes, delivery settings). Automatic restore from file is disabled — you can only inspect the selected file’s contents here; restoring is done manually during maintenance. Orders, users, invoices, and products in PostgreSQL are not included.',
        'Open backup',
    ],
    [
        'Mailings',
        'The one place for manual mailings (Marketing → Mailings). «Marketing mailing» goes only to those who agreed to advertising: subscribers, including those without an account (the whole audience, a segment or picked addresses, email only), or clients with an account (email and/or the personal account, attachments); the sending method follows from the audience. «Service notification» is about orders, the account or how the shop works, for clients with an account by their settings; not for advertising. The letter is built in the shared editor (text, images, buttons, variables {first_name}, {last_name}, {email}); the account gets its own text without variables. The channel choice only narrows delivery. Check the number of letters and cards and the preview before sending. A mailing you start is saved as a draft automatically (the «Drafts» tab); ready letters can be kept as templates (the «Templates» tab) — without recipients or attachments. A mailing with a partial or unknown result is never repeated automatically: only as a copy with the recipients chosen again. Details — «Help» in the mailings centre itself.',
        'Open mailings',
    ],
    [
        'Customer cards',
        'Manage B2B companies, registration codes, access requests, roles, order approvals, and printable customer cards.',
        'Open customer cards',
    ],
    [
        'Review moderation',
        'Filter customer reviews, hide or republish them, and monitor rating statistics without deleting review history.',
        'Open reviews',
    ],
    [
        'Returns and cancellations',
        'Process return requests, update their status, add a manager note, and filter by date, status, or amount.',
        'Open returns',
    ],
    [
        'Inventory alerts',
        'Set low-stock thresholds and monitor products that require replenishment from the admin dashboard.',
        'Open alerts',
    ],
    [
        'Bulk price update',
        'Change prices by category, brand, or selection using percentages or fixed values, with a preview before applying.',
        'Open bulk pricing',
    ],
    [
        'Promotional campaigns',
        'Create dated campaigns for product categories and compare their order performance in promotional analytics.',
        'Open campaigns',
    ],
    [
        'Email templates',
        'Edit transactional email subjects and HTML, use supported variables, and preview test values before saving.',
        'Open templates',
    ],
    [
        'Website pages',
        'Edit registered website text and images separately for RU, EN, and LV, or reset a value to its default.',
        'Open pages',
    ],
    [
        'Banners',
        'Manage homepage banner content, links, buttons, colors, visibility, and display order.',
        'Open banners',
    ],
    [
        'Categories and brands',
        'Manage category structure, translations, status, and brand cards. Check linked products before deleting a category.',
        'Open categories',
    ],
    [
        'Shipping, localization, and B2B prices',
        'Configure shipping and payment methods and localization settings here. B2B price groups can currently only be created and edited on this screen — they do not yet affect actual catalog or checkout prices. After changing shipping or payment settings, verify the result with a test checkout on a suitable account.',
        'Open shipping',
    ],
    [
        'System logs',
        'Use the activity log for administrator changes and system logs for errors and technical diagnostics.',
        'Open system logs',
    ],
].map(([title, description, linkLabel]) => ({ title, description, linkLabel }));

const articlesLv: ArticleTranslation[] = [
    [
        'Kataloga pārvaldība',
        'Pievienojiet un rediģējiet produktus, cenas, krājumus, attēlus, īpašības un SEO. Dzēstos produktus var atjaunot no arhīva.',
        'Atvērt katalogu',
    ],
    [
        'Produktu dublikāti',
        'Atrodiet produktus ar vienādu nosaukumu vai SKU pēc importa un atveriet katru dublikātu redaktorā.',
        'Atrast dublikātus',
    ],
    [
        'Darbs ar pasūtījumiem',
        'Meklējiet un filtrējiet pasūtījumus, pārbaudiet piegādi, mainiet statusus, drukājiet dokumentus un eksportējiet CSV.',
        'Atvērt pasūtījumus',
    ],
    [
        'Klienta profils',
        'Skatiet klienta kontaktus, pasūtījumu un atgriešanu vēsturi, tēriņus, vidējo pirkumu un populārākos produktus.',
        'Klientu segmenti',
    ],
    [
        'Analītika: ABC un kohortas',
        'ABC analīze parāda svarīgākos produktus, kohortas — klientu noturēšanu, bet SEO pārskats — nepilnīgas produktu kartītes.',
        'Atvērt analītiku',
    ],
    [
        'Pārdošanas analītika',
        'Sekojiet ieņēmumiem, pasūtījumiem, vidējai pirkuma summai, populārākajiem produktiem, zīmoliem un kategorijām.',
        'Atvērt pārdošanas analītiku',
    ],
    [
        'Promokodi un atlaides',
        'Veidojiet kuponus un norādiet atlaidi, minimālo summu, derīguma termiņu, izmantošanas limitu un statusu.',
        'Atvērt atlaides',
    ],
    [
        'Klientu segmenti',
        'Klientu grupas pēc pasūtījumiem un ieņēmumiem: VIP, pastāvīgie, jaunie, neaktīvie. «Izveidot izsūtni segmentam» atver sadaļu «Izsūtnes» ar jau izvēlētu segmentu.',
        'Atvērt segmentus',
    ],
    [
        'Bonusu programma',
        'Iestatiet bonusu uzkrāšanas likmi, maksimālo apmaksas daļu un minimālo pasūtījuma summu.',
        'Atvērt iestatījumus',
    ],
    [
        'Bloga pārvaldība',
        'Veidojiet daudzvalodu rakstus ar saturu, vāka attēlu, SEO laukiem un melnraksta režīmu.',
        'Atvērt blogu',
    ],
    [
        'Mediju bibliotēka',
        'Augšupielādējiet, aizstājiet, atlasiet un dzēsiet attēlus un pārbaudiet, kuros produktos tie tiek izmantoti.',
        'Atvērt mediju bibliotēku',
    ],
    [
        'B2B pieprasījumi (RFQ)',
        'Apstrādājiet cenu pieprasījumus, norādiet cenu, nosacījumus un termiņu un sekojiet statusu vēsturei.',
        'Atvērt RFQ',
    ],
    [
        'Imports / Eksports',
        'Eksportējiet katalogu CSV, rediģējiet to un pirms importa pārbaudiet katras rindas paredzēto darbību.',
        'Atvērt importu',
    ],
    [
        'Globālā meklēšana',
        'Nospiediet Ctrl+K vai ⌘K jebkurā administrēšanas lapā, lai atrastu produktus, pasūtījumus, klientus un sadaļas.',
        'Uz sākumlapu',
    ],
    [
        'Administratoru darbību žurnāls',
        'Skatiet, kurš mainīja pasūtījumu, produktu, kuponu vai atgriešanu, tostarp vērtības pirms un pēc darbības.',
        'Atvērt darbību žurnālu',
    ],
    [
        'Rezerves kopēšana',
        'Lejupielādējiet veikala failu iestatījumu (blogs, vietnes saturs, baneri, promokodi, piegādes iestatījumi) JSON eksportu. Automātiskā atjaunošana no faila ir atspējota — šeit var tikai pārbaudīt izvēlētā faila saturu; atjaunošanu veic manuāli apkopes laikā. Pasūtījumi, lietotāji, rēķini un produkti PostgreSQL datubāzē šeit netiek iekļauti.',
        'Atvērt rezerves kopijas',
    ],
    [
        'Izsūtnes',
        'Vienota vieta manuālām izsūtnēm (Mārketings → Izsūtnes). «Reklāmas izsūtne» — tikai tiem, kas piekrituši reklāmai: abonentiem, arī bez konta (visa auditorija, segments vai izvēlētas adreses, tikai e-pasts), vai klientiem ar kontu (e-pasts un/vai personīgais konts, pielikumi); sūtīšanas veids izriet no auditorijas. «Servisa paziņojums» — par pasūtījumiem, kontu, veikala darbu, klientiem ar kontu pēc viņu iestatījumiem; ne reklāmai. Vēstule tiek veidota kopīgajā redaktorā (teksts, attēli, pogas, mainīgie {first_name}, {last_name}, {email}); kontam — atsevišķs teksts bez mainīgajiem. Kanāla izvēle tikai sašaurina piegādi. Pirms nosūtīšanas pārbaudiet vēstuļu un kartīšu skaitu un priekšskatījumu. Iesākta izsūtne automātiski tiek saglabāta kā melnraksts (cilne «Melnraksti»); gatavas vēstules var glabāt kā veidnes (cilne «Veidnes») — bez saņēmējiem un pielikumiem. Izsūtni ar daļēju vai nezināmu rezultātu automātiski neatkārto: tikai kā kopiju ar no jauna izvēlētiem saņēmējiem. Sīkāk — «Palīdzība» pašā izsūtņu centrā.',
        'Atvērt izsūtnes',
    ],
    [
        'Klientu kartes',
        'Pārvaldiet B2B uzņēmumus, reģistrācijas kodus, piekļuves pieprasījumus, lomas, pasūtījumu apstiprināšanu un klientu kartes.',
        'Atvērt klientu kartes',
    ],
    [
        'Atsauksmju moderēšana',
        'Filtrējiet klientu atsauksmes, paslēpiet vai publicējiet tās un sekojiet vērtējumu statistikai.',
        'Atvērt atsauksmes',
    ],
    [
        'Atgriešana un atcelšana',
        'Apstrādājiet atgriešanas pieprasījumus, mainiet statusu, pievienojiet vadītāja piezīmi un izmantojiet filtrus.',
        'Atvērt atgriešanu',
    ],
    [
        'Krājumu brīdinājumi',
        'Iestatiet zema krājuma sliekšņus un administrēšanas panelī sekojiet produktiem, kas jāpapildina.',
        'Atvērt brīdinājumus',
    ],
    [
        'Cenu masveida atjaunināšana',
        'Mainiet cenas pēc kategorijas, zīmola vai atlases ar procentiem vai fiksētu vērtību un pirms tam apskatiet priekšskatījumu.',
        'Atvērt cenu redaktoru',
    ],
    [
        'Reklāmas kampaņas',
        'Veidojiet kampaņas produktu kategorijām un salīdziniet to pasūtījumu rezultātus reklāmas analītikā.',
        'Atvērt kampaņas',
    ],
    [
        'E-pasta veidnes',
        'Rediģējiet transakciju vēstuļu tēmas un HTML, izmantojiet mainīgos un pirms saglabāšanas atveriet priekšskatījumu.',
        'Atvērt veidnes',
    ],
    [
        'Vietnes lapas',
        'Rediģējiet reģistrēto vietnes tekstu un attēlus atsevišķi RU, EN un LV valodai vai atiestatiet sākotnējo vērtību.',
        'Atvērt lapas',
    ],
    [
        'Baneri',
        'Pārvaldiet sākumlapas baneru saturu, saites, pogas, krāsas, redzamību un secību.',
        'Atvērt banerus',
    ],
    [
        'Kategorijas un zīmoli',
        'Pārvaldiet kategoriju struktūru, tulkojumus, statusu un zīmolu kartītes. Pirms dzēšanas pārbaudiet saistītos produktus.',
        'Atvērt kategorijas',
    ],
    [
        'Piegāde, lokalizācija un B2B cenas',
        'Šeit konfigurējiet piegādes un apmaksas veidus, kā arī lokalizācijas iestatījumus. B2B cenu grupas pagaidām var tikai izveidot un rediģēt šajā ekrānā — tās vēl neietekmē faktiskās cenas katalogā vai pasūtījuma noformēšanā. Pēc piegādes vai apmaksas iestatījumu maiņas pārbaudiet rezultātu ar testa pasūtījumu piemērotā kontā.',
        'Atvērt piegādi',
    ],
    [
        'Sistēmas žurnāli',
        'Administratoru izmaiņām izmantojiet darbību žurnālu, bet kļūdām un tehniskai diagnostikai — sistēmas žurnālus.',
        'Atvērt sistēmas žurnālus',
    ],
].map(([title, description, linkLabel]) => ({ title, description, linkLabel }));


export type KnowledgeLanguage = 'ru' | 'en' | 'lv';

export function getKnowledgeArticles(language: KnowledgeLanguage): KnowledgeArticle[] {
    const translations = language === 'en' ? articlesEn : language === 'lv' ? articlesLv : null;
    return articles.map((article, index) => ({ ...article, ...(translations?.[index] ?? {}) }));
}

