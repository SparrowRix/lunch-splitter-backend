import { formatCardNumber, isMaskedCardNumber } from '../bills/domain';
import { BillView, dishLabels } from '../bills/bill-view.service';
import { ConfirmPaymentResult } from '../bills/bill-payments.service';
import { formatDate, formatMoney } from '../bills/render/format';
import { DEFAULT_LANG, Lang, texts } from '../i18n';

/** Лимит Telegram на подпись к фото. */
export const CAPTION_LIMIT = 1024;

/** Подпись вместо чека, который удалили, а сообщение бот убрать уже не смог. */
export const CANCELLED_CAPTION = '❌ <b>Chek bekor qilindi</b>';

/** Кнопка под фото в группе — общая для всех, поэтому без значка и цвета. */
export const PAID_BUTTON_TEXT = 'To‘ladim';
const PAID_PREFIX = 'paid:';

export function paidCallbackData(billId: string): string {
  return `${PAID_PREFIX}${billId}`;
}

/** Достаёт billId из callback_data кнопки «To‘ladim»; null — это не наша кнопка. */
export function parsePaidCallbackData(data: string | undefined): string | null {
  const match = data?.match(/^paid:([0-9a-f-]{36})$/i);
  return match ? match[1] : null;
}

/** Ответ на нажатие «To‘ladim» — его видит только нажавший, поэтому на его языке. */
export function confirmMessage(result: ConfirmPaymentResult, lang: Lang = DEFAULT_LANG): string {
  return texts(lang).bot.confirm[result];
}

/** То же по-узбекски (язык по умолчанию). */
export const CONFIRM_MESSAGES: Record<ConfirmPaymentResult, string> = texts(DEFAULT_LANG).bot.confirm;

/**
 * Подпись под таблицей (HTML): кто платил, карта, кто уже перевёл и кто ещё должен.
 * Обновляется после каждого «To‘ladim». Карта — обычным текстом, не <code>: <code>
 * копируется нажатием вместе с пробелами, а без пробелов её копирует кнопка
 * (cardCopyButton).
 */
export function buildBillCaption(view: BillView): string {
  // Подпись видит вся группа — она на языке группы.
  const all = texts(view.groupLang ?? DEFAULT_LANG);
  const t = all.group;
  const header = [
    `🍽 <b>${t.title}</b> · ${formatDate(view.createdAt)}${view.editedAt ? ` · ✏️ ${t.edited}` : ''}`,
    `💳 <b>${escapeHtml(view.payerName)}</b>${view.payerCardNumber ? `: ${formatCardNumber(view.payerCardNumber)}` : ''}`,
    `${t.total}: <b>${formatMoney(view.totalAmount)} ${all.currency}</b>`,
    // Чек внёс не плательщик — группа видит, кто именно.
    ...(view.createdByName ? [`✍️ ${t.createdBy}: ${escapeHtml(view.createdByName)}`] : []),
  ].join('\n');
  // Оплатил до правки чека, а сумма изменилась: рядом — сколько доплатить (+) или вернуть (−).
  const line = (p: BillView['participants'][number]) =>
    paymentStatusLine(p, t.guest) +
    (p.adjustment ? ` (${t.difference} ${p.adjustment > 0 ? '+' : '−'}${formatMoney(Math.abs(p.adjustment))})` : '');

  const debtors = view.participants.filter((p) => !p.isPayer && p.amountDue > 0);
  if (debtors.length === 0) return header;
  const paid = debtors.filter((p) => p.status === 'PAID');
  const pending = debtors.filter((p) => p.status === 'PENDING');

  const footer =
    pending.length === 0
      ? t.allPaid
      : t.paidProgress(paid.length, debtors.length);
  const build = (lines: string[]) => `${header}\n\n${lines.join('\n')}\n\n${footer}`;

  // Каждый участник строкой в порядке таблицы: ⛔ — ещё должен, ✅ — перевёл.
  const full = build(debtors.map(line));
  if (full.length <= CAPTION_LIMIT) return full;

  // Не влезает в лимит подписи: оплативших — одной строкой, должников — сколько влезет.
  const paidSummary = paid.length > 0 ? [t.paidSummary(paid.length)] : [];
  for (let shown = pending.length; shown >= 0; shown--) {
    const hidden = pending.length - shown;
    const caption = build([
      ...pending.slice(0, shown).map(line),
      ...(hidden ? [t.andMore(hidden)] : []),
      ...paidSummary,
    ]);
    if (caption.length <= CAPTION_LIMIT) return caption;
  }
  return header;
}

/** «⛔ Dilya — 55 200» (ещё должен) или «✅ Bek — 48 300» (перевёл). */
function paymentStatusLine(p: BillView['participants'][number], guest: string): string {
  const mark = p.status === 'PAID' ? '✅' : '⛔';
  return `${mark} ${escapeHtml(p.name)}${p.telegramId === null ? ` (${guest})` : ''} — ${formatMoney(p.amountDue)}`;
}

/** Квитанция в личку тому, кто нажал «To‘ladim»: кому, за что и сколько он перевёл. */
export function buildPaidReceipt(
  view: BillView,
  participant: BillView['participants'][number],
  lang: Lang = DEFAULT_LANG,
): string {
  const t = texts(lang);
  const dishList = dishLabels(participant.dishShares, lang);
  const dishes = dishList.length > 0 ? ` — ${escapeHtml(dishList.join(', '))}` : '';
  return [
    `✅ <b>${t.bot.receiptTitle}</b>`,
    '',
    `${t.bot.receiptTo}: <b>${escapeHtml(view.payerName)}</b>${view.payerCardNumber ? ` (${formatCardNumber(view.payerCardNumber)})` : ''}`,
    `${t.bot.receiptFor(formatDate(view.createdAt))}${dishes}`,
    `${t.bot.receiptAmount}: <b>${formatMoney(participant.amountDue)} ${t.currency}</b>`,
  ].join('\n');
}

/**
 * Кнопка «To‘ladim» в личке (про самого человека): ⛔ и красная — ещё не
 * оплачено, ✅ и зелёная — оплачено. Цвет (style) показывают новые клиенты
 * Telegram, старые игнорируют поле — значок виден всем. Надпись — на языке человека.
 */
export const PAY_BUTTON_PENDING = '⛔ To‘ladim';
export const PAY_BUTTON_DONE = '✅ To‘ladim';

export function payButton(billId: string, paid: boolean, lang: Lang = DEFAULT_LANG) {
  return {
    text: `${paid ? '✅' : '⛔'} ${texts(lang).bot.payButton}`,
    callback_data: paidCallbackData(billId),
    style: paid ? ('success' as const) : ('danger' as const),
  };
}

export interface CopyButton {
  /** Надпись: числа разбиты пробелами, чтобы их было легко прочитать. */
  text: string;
  /** Что попадёт в буфер: только цифры — банковские приложения вставляют их целиком. */
  copy: string;
}

/** Кнопка копирования карты плательщика (copy_text): видно с пробелами, копируются цифры. */
export function cardCopyButton(cardNumber: string | null): CopyButton | null {
  // Замаскированный номер (карту удалили) копировать незачем: по нему не перевести.
  if (!cardNumber || isMaskedCardNumber(cardNumber)) return null;
  return { text: `💳 ${formatCardNumber(cardNumber)}`, copy: cardNumber };
}

/**
 * «📋 Mening summam» под таблицей. Кнопки в группе одинаковы для всех, поэтому
 * свою сумму каждый получает в личку от бота (onCallbackQuery → sendMessage).
 */
export const MY_AMOUNT_BUTTON_TEXT = '📋 Mening summam';

export function myAmountCallbackData(billId: string): string {
  return `my:${billId}`;
}

export function parseMyAmountCallbackData(data: string | undefined): string | null {
  const match = data?.match(/^my:([0-9a-f-]{36})$/i);
  return match ? match[1] : null;
}

/**
 * Параметр /start: бот не может написать первым тому, кто его ни разу не открывал,
 * поэтому кнопка открывает чат t.me/<bot>?start=my_<billId>, и после «Start»
 * сумма приходит сразу.
 */
export function myAmountStartPayload(billId: string): string {
  return `my_${billId}`;
}

export function parseMyAmountStartPayload(payload: string | undefined): string | null {
  const match = payload?.trim().match(/^my_([0-9a-f-]{36})$/i);
  return match ? match[1] : null;
}

/** Личное сообщение с долей участника: сумма и карта копируются кнопками без пробелов. */
export function buildMyAmountMessage(
  view: BillView,
  participant: BillView['participants'][number],
  lang: Lang = DEFAULT_LANG,
): { text: string; amountButton: CopyButton; cardButton: CopyButton | null } {
  const t = texts(lang);
  const lines = [
    `🍽 <b>${t.bot.billTitle}</b> · ${formatDate(view.createdAt)}`,
    `${t.bot.yourShare}: <b>${formatMoney(participant.amountDue)} ${t.currency}</b>`,
  ];
  const dishes = dishLabels(participant.dishShares, lang);
  if (dishes.length > 0) {
    lines.push(`<i>${escapeHtml(dishes.join(', '))}</i>`);
  }
  lines.push(
    `💳 ${escapeHtml(view.payerName)}${view.payerCardNumber ? `: ${formatCardNumber(view.payerCardNumber)}` : ''}`,
    '',
    cardCopyButton(view.payerCardNumber) ? t.bot.copyHint : t.bot.copyHintNoCard,
  );
  return {
    text: lines.join('\n'),
    amountButton: { text: `📋 ${formatMoney(participant.amountDue)} ${t.currency}`, copy: String(participant.amountDue) },
    cardButton: cardCopyButton(view.payerCardNumber),
  };
}

/**
 * Приветствие бота в группе, куда его добавили: что он делает и как начать.
 * photo — распознавание чеков включено; isAdmin — бот уже администратор (иначе
 * просим сделать его администратором: так он видит вступления и выходы).
 */
export function buildWelcome(
  t: { welcome: string; welcomePhoto: string; welcomeStart: string; welcomeAdmin: string },
  options: { photo: boolean; isAdmin: boolean },
): string {
  return [
    `${t.welcome}${options.photo ? ` ${t.welcomePhoto}` : ''}`,
    t.welcomeStart,
    ...(options.isAdmin ? [] : [t.welcomeAdmin]),
  ].join('\n\n');
}

/** Кнопка «Farq to‘g‘irlandi» под личным сообщением о разнице после правки чека. */
export function adjustmentCallbackData(billId: string): string {
  return `adj:${billId}`;
}

export function parseAdjustmentCallbackData(data: string | undefined): string | null {
  const match = data?.match(/^adj:([0-9a-f-]{36})$/i);
  return match ? match[1] : null;
}

/**
 * Личное сообщение тому, кто оплатил до правки чека: сколько он перевёл, сколько
 * должен теперь и что с разницей — доплатить плательщику или получить от него.
 */
export function buildAdjustmentMessage(view: BillView, paid: number, due: number, lang: Lang = DEFAULT_LANG): string {
  const t = texts(lang);
  const difference = due - paid;
  const amount = formatMoney(Math.abs(difference));
  const payer = escapeHtml(view.payerName);
  return [
    `✏️ <b>${t.bot.adjustTitle(formatDate(view.createdAt))}</b>`,
    '',
    `${t.bot.adjustPaid}: ${formatMoney(paid)} ${t.currency}`,
    `${t.bot.adjustNow}: <b>${formatMoney(due)} ${t.currency}</b>`,
    difference > 0
      ? `${t.bot.adjustOwe(amount, payer)}${view.payerCardNumber ? `\n💳 ${formatCardNumber(view.payerCardNumber)}` : ''}`
      : t.bot.adjustRefund(amount, payer),
  ].join('\n');
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
