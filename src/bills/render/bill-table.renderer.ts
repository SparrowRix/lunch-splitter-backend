import { createCanvas, GlobalFonts, SKRSContext2D } from '@napi-rs/canvas';
import { formatCardNumber } from '../domain';
import { BillView } from '../bill-view.service';
import { DEFAULT_LANG, texts } from '../../i18n';
import { formatDate, formatMoney, formatPercent } from './format';

// DejaVu Sans покрывает кириллицу и узбекскую латиницу (oʻ, gʻ) и не зависит от
// шрифтов в системе/контейнере.
const FONT = 'LunchSans';
const FONT_BOLD = 'LunchSansBold';
let fontsRegistered = false;
function registerFonts(): void {
  if (fontsRegistered) return;
  GlobalFonts.registerFromPath(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'), FONT);
  GlobalFonts.registerFromPath(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf'), FONT_BOLD);
  fontsRegistered = true;
}

const SCALE = 2; // рисуем в 2× для чёткости на телефонах
const WIDTH = 960;
const PAD = 32;

const COLORS = {
  background: '#f4f1ea',
  card: '#ffffff',
  text: '#1f2328',
  muted: '#6b7280',
  line: '#e5e1d8',
  accent: '#0f766e',
  accentSoft: '#e6f4f1',
  headerRow: '#f8f6f1',
  payerRow: '#f2f8f6',
};

// Колонки таблицы: x-координата правого края для сумм, левого — для текста.
const COL = {
  index: PAD + 36,
  name: PAD + 72,
  nameWidth: 420,
  items: PAD + 600,
  fee: PAD + 740,
  total: WIDTH - PAD - 36,
};

const ROW_PAD = 14;
const NAME_LINE = 26;
const DISH_LINE = 21;
const MAX_DISH_LINES = 2;

/** Рисует итоговую таблицу чека в PNG. */
export function renderBillTable(view: BillView): Buffer {
  registerFonts();
  // Таблицу видит вся группа — подписи на языке группы.
  const all = texts(view.groupLang ?? DEFAULT_LANG);
  const t = all.group;

  const measureCanvas = createCanvas(10, 10);
  const measure = measureCanvas.getContext('2d');
  // Строка с нулевой суммой — человека убрали из чека, ему только вернуть деньги: в таблице его нет.
  const rows = view.participants.filter((p) => p.amountDue > 0).map((p) => {
    measure.font = `15px ${FONT}`;
    const dishLines = wrapText(measure, p.dishes.join(', '), COL.nameWidth, MAX_DISH_LINES);
    const height = ROW_PAD * 2 + NAME_LINE + dishLines.length * DISH_LINE;
    return { p, dishLines, height };
  });

  const headerHeight = 196;
  const tableHeaderHeight = 44;
  const footerHeight = 146;
  const tableHeight = tableHeaderHeight + rows.reduce((acc, r) => acc + r.height, 0);
  const height = PAD + headerHeight + tableHeight + footerHeight + PAD;

  const canvas = createCanvas(WIDTH * SCALE, height * SCALE);
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);

  ctx.fillStyle = COLORS.background;
  ctx.fillRect(0, 0, WIDTH, height);
  roundRect(ctx, PAD / 2, PAD / 2, WIDTH - PAD, height - PAD, 20, COLORS.card);

  // Заголовок
  let y = PAD + 30;
  text(ctx, t.title, PAD + 20, y, `bold 30px ${FONT_BOLD}`, COLORS.text);
  text(ctx, formatDate(view.createdAt), COL.total, y, `20px ${FONT}`, COLORS.muted, 'right');

  // Плашка плательщика
  y += 26;
  const boxY = y;
  roundRect(ctx, PAD + 20, boxY, WIDTH - 2 * PAD - 40, 112, 14, COLORS.accentSoft);
  text(ctx, t.payer, PAD + 40, boxY + 32, `16px ${FONT}`, COLORS.accent);
  text(ctx, view.payerName, PAD + 40, boxY + 62, `bold 24px ${FONT_BOLD}`, COLORS.text);
  const cardLine = [view.payerCardHolder, view.payerCardBank].filter(Boolean).join(' · ');
  if (cardLine) text(ctx, cardLine, PAD + 40, boxY + 92, `16px ${FONT}`, COLORS.muted);
  if (view.payerCardNumber) {
    text(ctx, t.card, COL.total - 4, boxY + 32, `16px ${FONT}`, COLORS.accent, 'right');
    text(ctx, formatCardNumber(view.payerCardNumber), COL.total - 4, boxY + 66, `bold 28px ${FONT_BOLD}`, COLORS.text, 'right');
  }

  // Шапка таблицы
  y = PAD + headerHeight;
  ctx.fillStyle = COLORS.headerRow;
  ctx.fillRect(PAD + 20, y, WIDTH - 2 * PAD - 40, tableHeaderHeight);
  const headerFont = `bold 15px ${FONT_BOLD}`;
  const headerY = y + 28;
  text(ctx, '№', COL.index, headerY, headerFont, COLORS.muted);
  text(ctx, t.participant, COL.name, headerY, headerFont, COLORS.muted);
  text(ctx, t.dishes, COL.items, headerY, headerFont, COLORS.muted, 'right');
  text(ctx, t.service(formatPercent(view.serviceFeePercent)), COL.fee, headerY, headerFont, COLORS.muted, 'right');
  text(ctx, t.toPay, COL.total, headerY, headerFont, COLORS.muted, 'right');
  y += tableHeaderHeight;

  // Строки
  rows.forEach(({ p, dishLines, height: rowHeight }, i) => {
    if (p.isPayer) {
      ctx.fillStyle = COLORS.payerRow;
      ctx.fillRect(PAD + 20, y, WIDTH - 2 * PAD - 40, rowHeight);
    }
    const nameY = y + ROW_PAD + 20;
    text(ctx, String(i + 1), COL.index, nameY, `17px ${FONT}`, COLORS.muted);
    ctx.font = `bold 19px ${FONT_BOLD}`;
    const name = ellipsize(ctx, p.name, COL.nameWidth - (p.isPayer ? 110 : 0));
    text(ctx, name, COL.name, nameY, ctx.font, COLORS.text);
    if (p.isPayer) {
      const nameWidth = ctx.measureText(name).width;
      text(ctx, t.payerBadge, COL.name + nameWidth + 10, nameY, `14px ${FONT}`, COLORS.accent);
    }
    dishLines.forEach((line, k) => {
      text(ctx, line, COL.name, nameY + 6 + (k + 1) * DISH_LINE - 4, `15px ${FONT}`, COLORS.muted);
    });
    text(ctx, formatMoney(p.itemsAmount), COL.items, nameY, `18px ${FONT}`, COLORS.text, 'right');
    text(ctx, formatMoney(p.serviceFeeAmount), COL.fee, nameY, `18px ${FONT}`, COLORS.text, 'right');
    text(
      ctx,
      formatMoney(p.amountDue),
      COL.total,
      nameY,
      `bold 20px ${FONT_BOLD}`,
      p.isPayer ? COLORS.muted : COLORS.accent,
      'right',
    );
    y += rowHeight;
    hLine(ctx, y);
  });

  // Итоги
  y += 36;
  const totalsLabelX = COL.fee;
  text(ctx, t.dishes, totalsLabelX, y, `17px ${FONT}`, COLORS.muted, 'right');
  text(ctx, formatMoney(view.subtotal), COL.total, y, `18px ${FONT}`, COLORS.text, 'right');
  y += 30;
  text(ctx, t.serviceFee(formatPercent(view.serviceFeePercent)), totalsLabelX, y, `17px ${FONT}`, COLORS.muted, 'right');
  text(ctx, formatMoney(view.serviceFeeAmount), COL.total, y, `18px ${FONT}`, COLORS.text, 'right');
  y += 18;
  roundRect(ctx, PAD + 20, y, WIDTH - 2 * PAD - 40, 52, 12, COLORS.accentSoft);
  text(ctx, t.total, COL.name, y + 35, `bold 22px ${FONT_BOLD}`, COLORS.accent);
  text(ctx, `${formatMoney(view.totalAmount)} ${all.currency}`, COL.total, y + 35, `bold 24px ${FONT_BOLD}`, COLORS.text, 'right');

  return canvas.toBuffer('image/png');
}

function text(
  ctx: SKRSContext2D,
  value: string,
  x: number,
  y: number,
  font: string,
  color: string,
  align: 'left' | 'right' | 'center' = 'left',
): void {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.fillText(value, x, y);
  ctx.textAlign = 'left';
}

function hLine(ctx: SKRSContext2D, y: number): void {
  ctx.strokeStyle = COLORS.line;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(PAD + 20, y);
  ctx.lineTo(WIDTH - PAD - 20, y);
  ctx.stroke();
}

function roundRect(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function ellipsize(ctx: SKRSContext2D, value: string, maxWidth: number): string {
  if (ctx.measureText(value).width <= maxWidth) return value;
  let cut = value;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/** Переносит текст по словам в maxLines строк; последняя обрезается многоточием. */
function wrapText(ctx: SKRSContext2D, value: string, maxWidth: number, maxLines: number): string[] {
  if (!value) return [];
  const words = value.split(' ');
  const lines: string[] = [];
  let current = '';
  for (let i = 0; i < words.length; i++) {
    const candidate = current ? `${current} ${words[i]}` : words[i];
    if (ctx.measureText(candidate).width <= maxWidth || !current) {
      current = candidate;
      continue;
    }
    lines.push(current);
    current = words[i];
    if (lines.length === maxLines - 1) {
      current = words.slice(i).join(' ');
      break;
    }
  }
  lines.push(ellipsize(ctx, current, maxWidth));
  return lines;
}
