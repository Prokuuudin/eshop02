import { DELIVERY_METHOD_NAMES_LV, type CheckoutDeliveryMethod } from './delivery'
import { Order } from '@/lib/orders-store'
import { translations } from '@/data/translations'
import { pointsToEuros } from '@/lib/bonus-program'
import { orderVat, storedVatBreakdown } from '@/lib/tax'
import { giftInvoiceText, giftUnitsOf } from '@/lib/gift-offer-text'
import { localizeVariantLabel } from '@/lib/variant-group-label'
import { COMPANY } from '@/data/company'
import { stores } from '@/data/stores'

/** Инвойс по умолчанию латышский; по запросу покупателя — английский.
 *  Адреса (продавца и магазина самовывоза) всегда латышские в обоих вариантах. */
export type InvoiceLang = 'lv' | 'en'

const esc = (s: unknown): string =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const LABELS: Record<InvoiceLang, Record<string, string>> = {
  lv: {
    invoice: 'RĒĶINS',
    number: 'Rēķina Nr.',
    date: 'Datums',
    seller: 'Pārdevējs',
    buyer: 'Pircējs',
    product: 'Nosaukums',
    qty: 'Daudzums',
    price: 'Cena',
    amount: 'Summa',
    goodsWithVat: 'Preces ar PVN',
    goodsWithoutVat: 'Preces bez PVN',
    bonusSpent: 'Izmantotie bonusi',
    delivery: 'Piegāde',
    discount: 'Atlaide',
    secondItem: 'Otrā prece ar atlaidi',
    tax: 'PVN 21%',
    taxIncluded: 'T.sk. PVN 21% par precēm',
    totalWithoutVat: 'Summa bez PVN',
    taxIncludedAll: 'T.sk. PVN 21%',
    roundingVat: 'PVN noapaļošanas korekcija',
    taxBreakdown: 'PVN sadalījums',
    total: 'KOPĀ',
    phone: 'Tālr.',
    sku: 'Artikuls',
    thankyou: 'Paldies par pasūtījumu!',
    orderNumber: 'Pasūtījuma numurs', orderDate: 'Pasūtījuma datums', supplier: 'Preču izsniedzējs',
    supplierName: 'Preču piegādātājs', taxCode: 'Nodokļu maksātāja kods', address: 'Adrese',
    payer: 'Maksātājs', recipient: 'Saņēmējs', name: 'Vārds, uzvārds', email: 'E-pasts',
    paymentMethod: 'Maksāšanas veids', deliveryMethod: 'Piegādes veids', products: 'Preces',
    amountWords: 'Summa vārdiem', paymentReference: 'Apmaksājot, lūdzu, norādiet rēķina numuru',
    notes: 'Piezīmes',
    created: 'Izveidota', note: 'Piezīme', paymentWarning: 'Ja rēķins netiks apmaksāts 3 darba dienu laikā, mēs būsim spiesti anulēt Jūsu pasūtījumu. Ja Jums rodas jautājumi, lūdzam sazināties ar mums pa e-pastu info@hairshop.lv.',
    bank: 'Banka',
    personalCode: 'Personas kods', regNumber: 'Reģistrācijas numurs', vatNumber: 'PVN numurs',
    contactPerson: 'Kontaktpersona', company: 'Uzņēmums',
    customerNumber: 'Klienta numurs',
  },
  en: {
    invoice: 'INVOICE',
    number: 'Invoice No.',
    date: 'Date',
    seller: 'Seller',
    buyer: 'Buyer',
    product: 'Product',
    qty: 'Qty',
    price: 'Price',
    amount: 'Amount',
    goodsWithVat: 'Goods incl. VAT',
    goodsWithoutVat: 'Goods excl. VAT',
    bonusSpent: 'Bonus points used',
    delivery: 'Delivery',
    discount: 'Discount',
    secondItem: 'Second item at a discount',
    tax: 'VAT (21%)',
    taxIncluded: 'Incl. VAT 21% on goods',
    totalWithoutVat: 'Total excl. VAT',
    taxIncludedAll: 'Incl. VAT 21%',
    roundingVat: 'VAT rounding adjustment',
    taxBreakdown: 'VAT breakdown',
    total: 'TOTAL',
    phone: 'Phone',
    sku: 'SKU',
    thankyou: 'Thank you for your order!',
    orderNumber: 'Order number', orderDate: 'Order date', supplier: 'Goods supplier',
    supplierName: 'Supplier', taxCode: 'Tax registration number', address: 'Address',
    payer: 'Payer', recipient: 'Recipient', name: 'Name', email: 'Email',
    paymentMethod: 'Payment method', deliveryMethod: 'Delivery method', products: 'Products',
    amountWords: 'Amount in words', paymentReference: 'When paying, please specify the invoice number',
    notes: 'Notes',
    created: 'Created', note: 'Note', paymentWarning: 'If the invoice is not paid within 3 business days, we will have to cancel your order. If you have any questions, please contact us at info@hairshop.lv.',
    bank: 'Bank',
    personalCode: 'Personal code', regNumber: 'Registration number', vatNumber: 'VAT number',
    contactPerson: 'Contact person', company: 'Company',
    customerNumber: 'Customer number',
  },
}

function eur(value: number): string {
  return `${value.toFixed(2)} €`
}

function formatVatNumber(): string {
  return `LV ${COMPANY.regNumber}`
}

function formatIban(value: string): string {
  return value.replace(/^(LV)(\d{2})([A-Z]{4})(\d{4})(\d{4})(\d{4})(\d)$/, '$1 $2 $3 $4 $5 $6 $7')
}

function formatInvoiceDate(value: Date | string): string {
  const date = new Date(value)
  return [date.getDate(), date.getMonth() + 1, date.getFullYear()]
    .map((part, index) => index < 2 ? String(part).padStart(2, '0') : String(part))
    .join('.')
}

const LV_ONES = ['', 'viens', 'divi', 'trīs', 'četri', 'pieci', 'seši', 'septiņi', 'astoņi', 'deviņi']
const LV_TEENS = ['desmit', 'vienpadsmit', 'divpadsmit', 'trīspadsmit', 'četrpadsmit', 'piecpadsmit', 'sešpadsmit', 'septiņpadsmit', 'astoņpadsmit', 'deviņpadsmit']
const LV_TENS = ['', '', 'divdesmit', 'trīsdesmit', 'četrdesmit', 'piecdesmit', 'sešdesmit', 'septiņdesmit', 'astoņdesmit', 'deviņdesmit']
const EN_ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

function lvUnder1000(n: number): string {
  const parts: string[] = []
  if (n >= 100) { const h = Math.floor(n / 100); parts.push(h === 1 ? 'simts' : `${LV_ONES[h]} simti`); n %= 100 }
  if (n >= 20) { parts.push(LV_TENS[Math.floor(n / 10)]); n %= 10 }
  else if (n >= 10) { parts.push(LV_TEENS[n - 10]); n = 0 }
  if (n) parts.push(LV_ONES[n])
  return parts.join(' ')
}

function enUnder1000(n: number): string {
  const parts: string[] = []
  if (n >= 100) { parts.push(`${EN_ONES[Math.floor(n / 100)]} hundred`); n %= 100 }
  if (n >= 20) { parts.push(EN_TENS[Math.floor(n / 10)]); n %= 10 }
  if (n) parts.push(EN_ONES[n])
  return parts.join(' ')
}

export function amountInWords(value: number, lang: InvoiceLang = 'lv'): string {
  const centsTotal = Math.round(Math.max(0, value) * 100)
  let euros = Math.floor(centsTotal / 100)
  const cents = centsTotal % 100
  const groups: string[] = []
  let scale = 0
  while (euros > 0) {
    const group = euros % 1000
    if (group) {
      const lvSingular = group % 10 === 1 && group % 100 !== 11
      const scaleWord = lang === 'en'
        ? ['', 'thousand', 'million'][scale]
        : scale === 1 ? (lvSingular ? 'tūkstotis' : 'tūkstoši') : scale === 2 ? (lvSingular ? 'miljons' : 'miljoni') : ''
      groups.unshift(`${lang === 'lv' ? lvUnder1000(group) : enUnder1000(group)} ${scaleWord ?? ''}`.trim())
    }
    euros = Math.floor(euros / 1000); scale++
  }
  const words = groups.join(' ') || (lang === 'lv' ? 'nulle' : 'zero')
  return lang === 'lv'
    ? `${words.charAt(0).toUpperCase()}${words.slice(1)} eiro un ${String(cents).padStart(2, '0')} ${cents % 10 === 1 && cents % 100 !== 11 ? 'cents' : 'centi'}`
    : `${words.charAt(0).toUpperCase()}${words.slice(1)} euros and ${String(cents).padStart(2, '0')} cents`
}

function paymentLabel(method: string, lang: InvoiceLang): string {
  const labels: Record<string, [string, string]> = { bank: ['Apmaksa ar pārskaitījumu', 'Bank transfer'], card: ['Apmaksa ar karti', 'Card payment'], cash: ['Apmaksa skaidrā naudā', 'Cash'] }
  return labels[method]?.[lang === 'lv' ? 0 : 1] ?? method
}

function deliveryLabel(order: Order, address: string, city: string): string {
  const destination = [city, address, order.deliveryMethod === 'pickup' ? '' : order.postalCode].filter(Boolean).join(', ')
  if (order.deliveryMethod === 'pickup') return `Saņemšana veikalā, ${destination}`
  const label = DELIVERY_METHOD_NAMES_LV[order.deliveryMethod as CheckoutDeliveryMethod] ?? 'Kurjers'
  const location = order.deliveryLocation
  return `${label}, ${location ? [location.name, location.address, location.city, location.postalCode].filter(Boolean).join(', ') : destination}`
}

function normalizeInvoiceLocation(value: string, lang: InvoiceLang): string {
  if (lang !== 'lv') return value
  return value.replace(/Riga/gi, 'Rīga').replace(/Рига/gi, 'Rīga')
}

/**
 * Для pickup-заказов в address/city лежит снимок адреса магазина на языке
 * оформления (в старых заказах — русский). Резолвим магазин по pickupStoreId,
 * а для старых снимков — по уникальному индексу LV-xxxx внутри строки,
 * и подставляем латышские название и адрес из data/stores.ts.
 * Адрес магазина остаётся латышским и в английском инвойсе.
 */
function lvDeliveryAddress(order: Order): { address: string; city: string } | null {
  if (order.deliveryMethod !== 'pickup') return null
  const store = order.pickupStoreId
    ? stores.find((s) => s.id === order.pickupStoreId)
    : stores.find((s) => {
        const postal = String(order.address ?? '').match(/LV-\d{4}/)
        return postal !== null && s.address.lv.includes(postal[0])
      })
  if (!store) return null
  return { address: `${translations.lv[`stores.${store.id}.name`]} — ${store.address.lv}`, city: store.city.lv }
}

/**
 * titles: карта productId → название на языке инвойса (Product.titleLv/titleEn).
 * item.title — снимок в языке корзины на момент заказа, поэтому без карты
 * название может остаться не на языке инвойса; передавайте её везде, где есть доступ к товарам.
 *
 * Customer-supplied invoicePersonalCode comes from the invoice details of this order.
 * It is never copied to the customer profile. The optional argument is a legacy fallback.
 */
export function buildInvoiceHtml(
  order: Order,
  titles?: Record<string, string>,
  lang: InvoiceLang = 'lv',
  assetBaseUrl = '',
  personalCode?: string
): string {
  const L = LABELS[lang]
  const date = formatInvoiceDate(order.createdAt)
  const pickup = lvDeliveryAddress(order)
  const buyerAddress = normalizeInvoiceLocation(pickup?.address ?? order.address, lang)
  const buyerCity = normalizeInvoiceLocation(pickup?.city ?? order.city, lang)

  const { model, included, vat, goodsWithoutVat, withoutVat } = orderVat(order)
  const breakdown = model === 'lines' ? storedVatBreakdown(order) : undefined
  const goodsTotal = breakdown ? breakdown.goods.reduce((sum, line) => sum + line.gross, 0) : order.subtotal
  const discount = breakdown ? -breakdown.discount.gross : order.discount

  const itemRows = order.items
    .map((item, index) => {
      const localTitle = titles?.[item.id] || translations[lang][`products.${item.id}.title`] || item.title
      const unitPrice = eur(item.price)
      const lineTotal = eur(breakdown?.goods[index]?.gross ?? item.price * item.quantity)
      // From the order, never the catalog: the option may have been renamed or removed since.
      const variantNote = item.variantLabel ? `<br/><small>${esc(localizeVariantLabel(item.variantLabel, lang))}</small>` : ''
      const gift = giftUnitsOf(item)
      const giftNote = gift ? `<br/><small>${giftInvoiceText(gift, eur(gift.discount), lang)}</small>` : ''
      const secondItem = breakdown?.goods[index]?.secondItemDiscount ?? 0
      const secondItemNote = secondItem > 0 ? `<br/><small>${L.secondItem}: −${eur(secondItem)}</small>` : ''
      return `
        <tr>
          <td>${esc(localTitle)}${variantNote}${giftNote}${secondItemNote}</td><td>${esc(item.sku ?? '')}</td><td>${unitPrice}</td><td>${item.quantity}</td><td>${lineTotal}</td>
        </tr>`
    })
    .join('')

  const discountRow = discount > 0
    ? `<tr><td>${L.discount}${breakdown ? " (ATL)" : ""}</td><td>−${eur(discount)}</td></tr>`
    : ''

  const amountRow = (label: string, amount: string) => `<tr><td>${label}:</td><td>${amount}</td></tr>`
  const bonusEuros = pointsToEuros(order.bonusSpent ?? 0)
  const vatRows = breakdown ? [
    ...breakdown.goods.map((line, index) => amountRow(esc(titles?.[order.items[index].id] || order.items[index].title), eur(line.vat))),
    ...(breakdown.discount.gross ? [amountRow(L.discount + ' (ATL)', eur(breakdown.discount.vat))] : []),
    ...(breakdown.delivery.gross ? [amountRow(L.delivery, eur(breakdown.delivery.vat))] : []),
    ...(breakdown.bonus.gross ? [amountRow(L.bonusSpent + ' (ATL)', eur(breakdown.bonus.vat))] : []),
    ...(breakdown.roundingVat ? [amountRow(L.roundingVat, eur(breakdown.roundingVat))] : []),
  ].join('') : ''

  const invoiceNumber = esc(order.id)
  const customer = `${esc(order.firstName)} ${esc(order.lastName)}`
  const customerAddress = [buyerAddress, buyerCity, !pickup ? order.postalCode : ''].filter(Boolean).map(esc).join(', ')
  const created = new Date(order.createdAt).toLocaleString(lang === 'en' ? 'en-GB' : 'lv-LV')
  const words = amountInWords(order.total, lang)
  const logoUrl = `${assetBaseUrl.replace(/\/$/, '')}/invoice-logo-2026.png`

  // Payer identity follows what the customer picked at checkout (individual vs
  // company) — see app/[lang]/checkout/CheckoutFormSections.tsx. The recipient
  // block below stays the delivery contact regardless of legal entity type.
  const legalDetails = order.legalDetails
  const invoiceCode = legalDetails?.customerType === 'individual' ? legalDetails.invoicePersonalCode || personalCode : personalCode
  const customerNumber = order.customerCardNumber?.trim()
  const customerNumberLine = customerNumber ? `${L.customerNumber}: ${esc(customerNumber)}<br/>` : ''
  const payerDetails = legalDetails?.customerType === 'company'
    ? `${L.company}: <strong>${esc(legalDetails.companyName)}</strong><br/>${customerNumberLine}${L.regNumber}: ${esc(legalDetails.regNumber)}<br/>${legalDetails.vatNumber ? `${L.vatNumber}: ${esc(legalDetails.vatNumber)}<br/>` : ''}${L.address}: ${esc(legalDetails.legalAddress)}<br/>${L.bank}: ${esc(legalDetails.bankName)}<br/>IBAN: ${esc(formatIban(legalDetails.iban))}<br/>${L.contactPerson}: ${customer}<br/>${L.email}: ${esc(order.email)}<br/>${L.phone}: ${esc(order.phone)}`
    : `${L.name}: ${customer}<br/>${customerNumberLine}${invoiceCode ? `${L.personalCode}: ${esc(invoiceCode)}<br/>` : ''}${L.email}: ${esc(order.email)}<br/>${L.phone}: ${esc(order.phone)}<br/>${L.address}: ${customerAddress}`

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${L.invoice} ${invoiceNumber}</title>
<style>
  @page{size:A4;margin:14mm} *{box-sizing:border-box} body{font-family:"Times New Roman",serif;font-size:15px;line-height:1.35;color:#111;margin:0;padding:24px;background:#fff;max-width:900px;margin-inline:auto}
  table{border-collapse:collapse;width:100%}
  .top{display:flex;justify-content:space-between;align-items:flex-start;min-height:82px;margin-bottom:8px;padding:2px 2px 0}.top-meta{line-height:1.3}.order-number{font-size:19px}.brand-logo{display:block;width:190px;height:auto;margin-top:0}
  .supplier{border:1px solid #555;padding:12px 14px;margin-bottom:12px}.supplier-grid,.parties{display:grid;grid-template-columns:1fr 1fr;gap:34px}.supplier-grid{margin-top:5px}.parties{margin:0 6px 16px}.line{line-height:1.6;padding:0 6px}.section-title{font-weight:bold;margin-bottom:5px}
  .items{table-layout:fixed}.items th,.items td,.notes th,.notes td{border:1px solid #444;padding:7px 8px;line-height:1.25;text-align:center;vertical-align:middle}.items th,.notes th{background:#ccc;font-weight:normal}.items td:nth-child(2),.items td:nth-child(3),.items td:nth-child(4),.items td:nth-child(5){white-space:nowrap}
  .totals{width:340px;margin:3px 0 0 auto}.totals td{padding:3px 4px;line-height:1.35}.totals td:first-child{text-align:right}.totals td:last-child{width:105px;text-align:right;white-space:nowrap}.total-row td{font-weight:bold;padding-top:5px}.words{margin-top:10px;text-align:right;font-weight:bold;line-height:1.4}
  .seller-name{display:inline-block;margin-bottom:2px;font-size:18px;font-weight:700}.method-line{display:inline-block;font-weight:700;line-height:1.4}.payment-info{margin-top:14px;line-height:1.55}.payment-reference{display:inline-block;margin-bottom:2px;font-size:18px;font-weight:700}.notes-title{margin-top:2px}.notes{margin-top:6px}.notes td{height:29px}
  @media print{body{padding:0}}
</style>
</head>
<body>
<div class="top"><div class="top-meta"><strong class="order-number">${L.orderNumber}: #${invoiceNumber}</strong><br/><strong>${L.orderDate}: ${date}</strong></div><img class="brand-logo" src="${esc(logoUrl)}" alt="hairshoppro.lv"/></div>
<div class="supplier"><div class="section-title">${L.supplier}${lang === 'en' ? ':' : ''}</div><div class="supplier-grid line"><div>${L.supplierName}: <strong class="seller-name">${COMPANY.name.toUpperCase()}</strong><br/>${L.taxCode}: ${formatVatNumber()}<br/>${L.address}: ${COMPANY.legalAddress}</div><div>${L.bank}: ${COMPANY.bankName}<br/>Konts: ${formatIban(COMPANY.bankAccount)}<br/>SWIFT: ${COMPANY.swift}</div></div></div>
<div class="parties"><div class="line"><div class="section-title">${L.payer}:</div>${payerDetails}<br/><br/><strong class="method-line">${L.paymentMethod}: ${esc(paymentLabel(order.paymentMethod, lang))}</strong></div><div class="line"><div class="section-title">${L.recipient}:</div>${L.name}: ${customer}<br/>${L.email}: ${esc(order.email)}<br/>${L.phone}: ${esc(order.phone)}<br/>${L.address}: ${customerAddress}<br/><br/><strong class="method-line">${L.deliveryMethod}: ${esc(deliveryLabel(order, buyerAddress || '', buyerCity || ''))}</strong></div></div>
<div class="section-title">${L.products}</div>
<table class="items">
  <thead>
    <tr>
      <th style="width:45%">${L.product}</th><th style="width:15%">${L.sku}</th><th style="width:15%">${L.price}</th><th style="width:10%">${L.qty}</th><th style="width:15%">${L.amount}</th>
    </tr>
  </thead>
  <tbody>
    ${itemRows}
  </tbody>
</table>

<table class="totals">
  ${amountRow(included ? L.goodsWithVat : L.goodsWithoutVat, eur(goodsTotal))}
  ${discountRow}
  ${amountRow(L.delivery, eur(order.delivery))}
  ${bonusEuros > 0 ? amountRow(L.bonusSpent + (breakdown ? " (ATL)" : ""), `−${eur(bonusEuros)}`) : ''}
  ${included ? '' : amountRow(L.tax, eur(vat))}
  <tr class="total-row"><td>${lang === 'lv' ? 'Pasūtījuma summa' : L.total}:</td><td>${eur(order.total)}</td></tr>
  ${model === 'lines' ? amountRow(L.totalWithoutVat, eur(withoutVat)) + amountRow(L.taxIncludedAll, eur(vat))
    : included ? amountRow(L.goodsWithoutVat, eur(goodsWithoutVat)) + amountRow(L.taxIncluded, eur(vat)) : ''}
</table>
${breakdown ? `<table class="totals"><caption>${L.taxBreakdown}</caption>${vatRows}</table>` : ""}
<div class="words">${L.amountWords}: ${esc(words)}</div>
<div class="payment-info"><strong class="payment-reference">${L.paymentReference}: ${invoiceNumber}</strong><br/><br/>${L.orderDate}: ${date}<br/><br/>${L.paymentWarning}<div class="section-title notes-title">${L.notes}</div></div>
<table class="notes"><thead><tr><th style="width:30%">${L.created}</th><th>${L.note}</th></tr></thead><tbody><tr><td>${created}</td><td></td></tr></tbody></table>
</body>
</html>`
}

/** Клиентский помощник: тянет названия товаров заказа на языке инвойса
 *  с /api/products/[id]; для английского фолбэк — латышское название. */
export async function fetchInvoiceTitles(
  items: Order['items'],
  lang: InvoiceLang = 'lv'
): Promise<Record<string, string>> {
  const ids = Array.from(new Set(items.map((i) => i.id)))
  const map: Record<string, string> = {}
  await Promise.all(
    ids.map(async (id) => {
      try {
        const res = await fetch(`/api/products/${encodeURIComponent(id)}`)
        if (!res.ok) return
        const data = await res.json()
        const p = data?.product
        const title = lang === 'en' ? p?.titleEn || p?.titleLv : p?.titleLv
        if (typeof title === 'string' && title.trim()) map[id] = title
      } catch {
        // нет сети/товара — останется снимок item.title
      }
    })
  )
  return map
}
