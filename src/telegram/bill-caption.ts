import { formatCardNumber } from '../bills/domain';
import { BillView } from '../bills/bill-view.service';
import { ConfirmPaymentResult } from '../bills/bill-payments.service';
import { formatDate, formatMoney } from '../bills/render/format';

/** Лимит Telegram на подпись к фото. */
export const CAPTION_LIMIT = 1024;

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
 * Подпись под таблицей (HTML): кто платил, карта (в <code>, чтобы копировалась
 * нажатием), кто уже перевёл и кто ещё должен. Обновляется после каждого «To‘ladim».
 */
export function buildBillCaption(view: BillView): string {
  const header = [
    `🍽 <b>Tushlik hisobi</b> · ${formatDate(view.createdAt)}`,
    `💳 <b>${escapeHtml(view.payerName)}</b>${view.payerCardNumber ? `: <code>${formatCardNumber(view.payerCardNumber)}</code>` : ''}`,
    `Jami: <b>${formatMoney(view.totalAmount)} so‘m</b>`,
  ].join('\n');

  const debtors = view.participants.filter((p) => !p.isPayer);
  const paid = debtors.filter((p) => p.status === 'PAID');
  const pending = debtors.filter((p) => p.status === 'PENDING');

  if (debtors.length > 0 && pending.length === 0) {
    return `${header}\n\n🎉 Hamma to‘ladi!`;
  }

  const lines: string[] = [];
  if (paid.length > 0) {
    lines.push(`✅ To‘ladi (${paid.length}/${debtors.length}): ${paid.map((p) => escapeHtml(p.name)).join(', ')}`);
  }
  const footer = '\n\nPulni o‘tkazgach, «To‘ladim» tugmasini bosing.';

  // Список должников режется, если не влезает в лимит подписи.
  const pendingParts = pending.map(
    (p) => `${escapeHtml(p.name)}${p.telegramId === null ? ' (mehmon)' : ''} — ${formatMoney(p.amountDue)}`,
  );
  const build = (shown: string[], hidden: number) => {
    const pendingLine = shown.length
      ? `⏳ Kutilmoqda: ${shown.join(', ')}${hidden ? ` va yana ${hidden} kishi` : ''}`
      : '';
    return `${header}\n\n${[...lines, pendingLine].filter(Boolean).join('\n')}${footer}`;
  };
  for (let shown = pendingParts.length; shown >= 0; shown--) {
    const caption = build(pendingParts.slice(0, shown), pendingParts.length - shown);
    if (caption.length <= CAPTION_LIMIT) return caption;
  }
  return header;
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
