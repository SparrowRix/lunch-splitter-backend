import { formatCardNumber } from '../bills/domain';
import { BillView } from '../bills/bill-view.service';
import { ConfirmPaymentResult } from '../bills/bill-payments.service';
import { formatDate, formatMoney } from '../bills/render/format';

/** Лимит Telegram на подпись к фото. */
export const CAPTION_LIMIT = 1024;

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

export const CONFIRM_MESSAGES: Record<ConfirmPaymentResult, string> = {
  CONFIRMED: '✅ To‘lov tasdiqlandi. Rahmat!',
  ALREADY_PAID: 'Siz ushbu chek uchun to‘lovni allaqachon tasdiqlagansiz',
  IS_PAYER: 'Bu chekni o‘zingiz to‘lagansiz — sizdan qarz yo‘q',
  NOT_PARTICIPANT: 'Siz bu tushlik ishtirokchilari ro‘yxatida yo‘qsiz',
  BILL_NOT_FOUND: 'Chek topilmadi',
};

/**
 * Подпись под таблицей (HTML): кто платил, карта, кто уже перевёл и кто ещё должен.
 * Обновляется после каждого «To‘ladim». Карта — обычным текстом, не <code>: <code>
 * копируется нажатием вместе с пробелами, а без пробелов её копирует кнопка
 * (cardCopyButton).
 */
export function buildBillCaption(view: BillView): string {
  const header = [
    `🍽 <b>Tushlik hisobi</b> · ${formatDate(view.createdAt)}`,
    `💳 <b>${escapeHtml(view.payerName)}</b>${view.payerCardNumber ? `: ${formatCardNumber(view.payerCardNumber)}` : ''}`,
    `Jami: <b>${formatMoney(view.totalAmount)} so‘m</b>`,
  ].join('\n');

  const debtors = view.participants.filter((p) => !p.isPayer);
  if (debtors.length === 0) return header;
  const paid = debtors.filter((p) => p.status === 'PAID');
  const pending = debtors.filter((p) => p.status === 'PENDING');

  const footer =
    pending.length === 0
      ? '🎉 Hamma to‘ladi!'
      : `To‘ladi: ${paid.length}/${debtors.length}. Pulni o‘tkazgach, «To‘ladim» tugmasini bosing.`;
  const build = (lines: string[]) => `${header}\n\n${lines.join('\n')}\n\n${footer}`;

  // Каждый участник строкой в порядке таблицы: ⛔ — ещё должен, ✅ — перевёл.
  const full = build(debtors.map(paymentStatusLine));
  if (full.length <= CAPTION_LIMIT) return full;

  // Не влезает в лимит подписи: оплативших — одной строкой, должников — сколько влезет.
  const paidSummary = paid.length > 0 ? [`✅ To‘lagan: ${paid.length} kishi`] : [];
  for (let shown = pending.length; shown >= 0; shown--) {
    const hidden = pending.length - shown;
    const caption = build([
      ...pending.slice(0, shown).map(paymentStatusLine),
      ...(hidden ? [`⛔ … va yana ${hidden} kishi`] : []),
      ...paidSummary,
    ]);
    if (caption.length <= CAPTION_LIMIT) return caption;
  }
  return header;
}

/** «⛔ Dilya — 55 200» (ещё должен) или «✅ Bek — 48 300» (перевёл). */
function paymentStatusLine(p: BillView['participants'][number]): string {
  const mark = p.status === 'PAID' ? '✅' : '⛔';
  return `${mark} ${escapeHtml(p.name)}${p.telegramId === null ? ' (mehmon)' : ''} — ${formatMoney(p.amountDue)}`;
}

/** Квитанция в личку тому, кто нажал «To‘ladim»: кому, за что и сколько он перевёл. */
export function buildPaidReceipt(view: BillView, participant: BillView['participants'][number]): string {
  const dishes = participant.dishes.length > 0 ? ` — ${escapeHtml(participant.dishes.join(', '))}` : '';
  return [
    '✅ <b>To‘lovingiz tasdiqlandi</b>',
    '',
    `Kimga: <b>${escapeHtml(view.payerName)}</b>${view.payerCardNumber ? ` (${formatCardNumber(view.payerCardNumber)})` : ''}`,
    `Nima uchun: tushlik ${formatDate(view.createdAt)}${dishes}`,
    `Qancha: <b>${formatMoney(participant.amountDue)} so‘m</b>`,
  ].join('\n');
}

/**
 * Кнопка «To‘ladim» в личке (про самого человека): ⛔ и красная — ещё не
 * оплачено, ✅ и зелёная — оплачено. Цвет (style) показывают новые клиенты
 * Telegram, старые игнорируют поле — значок виден всем.
 */
export const PAY_BUTTON_PENDING = '⛔ To‘ladim';
export const PAY_BUTTON_DONE = '✅ To‘ladim';

export function payButton(billId: string, paid: boolean) {
  return {
    text: paid ? PAY_BUTTON_DONE : PAY_BUTTON_PENDING,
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
  return cardNumber ? { text: `💳 ${formatCardNumber(cardNumber)}`, copy: cardNumber } : null;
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
): { text: string; amountButton: CopyButton; cardButton: CopyButton | null } {
  const lines = [
    `🍽 <b>Tushlik hisobi</b> · ${formatDate(view.createdAt)}`,
    `Sizning ulushingiz: <b>${formatMoney(participant.amountDue)} so‘m</b>`,
  ];
  if (participant.dishes.length > 0) {
    lines.push(`<i>${escapeHtml(participant.dishes.join(', '))}</i>`);
  }
  lines.push(
    `💳 ${escapeHtml(view.payerName)}${view.payerCardNumber ? `: ${formatCardNumber(view.payerCardNumber)}` : ''}`,
    '',
    'Summa va kartani pastdagi tugmalar bilan nusxalang. Pulni o‘tkazgach, «To‘ladim» tugmasini bosing.',
  );
  return {
    text: lines.join('\n'),
    amountButton: { text: `📋 ${formatMoney(participant.amountDue)} so‘m`, copy: String(participant.amountDue) },
    cardButton: cardCopyButton(view.payerCardNumber),
  };
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
