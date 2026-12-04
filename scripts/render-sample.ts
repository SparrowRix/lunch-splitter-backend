// Рисует таблицу на примере обеда из ТЗ: pnpm exec tsx scripts/render-sample.ts <out.png>
import { writeFileSync } from 'node:fs';
import { renderBillTable } from '../src/bills/render/bill-table.renderer';
import { BillView } from '../src/bills/bill-view.service';

const p = (name: string, dishes: string[], items: number, fee: number, isPayer = false) => ({
  userId: name, name, telegramId: null, isPayer, dishes,
  itemsAmount: items, serviceFeeAmount: fee, amountDue: items + fee,
  status: isPayer ? 'PAID' : 'PENDING',
}) as BillView['participants'][number];

const view: BillView = {
  billId: 'demo', groupId: 'demo', createdAt: new Date('2026-12-04T08:15:00Z'), chatId: -100, threadId: 1, summaryMessageId: null,
  payerName: 'Alisher Valiyev', payerCardNumber: '8600123456789012', payerCardHolder: 'ALISHER VALIYEV', payerCardBank: 'Kapitalbank',
  subtotal: 258_000, serviceFeePercent: 15, serviceFeeAmount: 38_700, totalAmount: 296_700,
  participants: [
    p('Alisher Valiyev', ['Патыр 1/3', 'Чай с лимоном 1/4', 'Хаш'], 53_500, 8_025, true),
    p('Bekzod', ['Патыр 1/3', 'Чай с лимоном 1/4', 'Уйгурский лагман'], 50_500, 7_575),
    p('Dilnoza Karimova', ['Патыр 1/3', 'Чай с лимоном 1/4', 'Норын', 'Ток дулма 1/2'], 75_500, 11_325),
    p('Jasur Toʻxtayev', ['Чай с лимоном 1/4', 'Гушт сай', 'Ток дулма 1/2', 'Салат Ачичук', 'Компот', 'Нон', 'Самса с тыквой', 'Шашлык из баранины', 'Лимонад'], 78_500, 11_775),
  ],
};
writeFileSync(process.argv[2] ?? 'sample.png', renderBillTable(view));
