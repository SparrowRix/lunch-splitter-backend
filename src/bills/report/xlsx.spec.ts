import { inflateRawSync } from 'node:zlib';
import { monthRange } from './group-report.service';
import { buildXlsx } from './xlsx';

/** Разбирает zip по центральному каталогу: имя файла → содержимое. */
function unzip(archive: Buffer): Map<string, string> {
  const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  const files = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    expect(archive.readUInt32LE(at)).toBe(0x02014b50);
    const packedSize = archive.readUInt32LE(at + 20);
    const size = archive.readUInt32LE(at + 24);
    const nameLength = archive.readUInt16LE(at + 28);
    const local = archive.readUInt32LE(at + 42);
    const name = archive.toString('utf8', at + 46, at + 46 + nameLength);
    const dataAt = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    const data = inflateRawSync(archive.subarray(dataAt, dataAt + packedSize));
    expect(data.length).toBe(size);
    files.set(name, data.toString('utf8'));
    at += 46 + nameLength;
  }
  return files;
}

describe('xlsx', () => {
  it('собирает книгу: листы, шапка, числа числами, текст экранирован', () => {
    const files = unzip(
      buildXlsx([
        { name: 'Люди', widths: [20, 10], header: ['Имя', 'Сумма'], rows: [['Ali & <Bek>', 45000]], total: ['Итого', 45000] },
        { name: 'Чеки: [1]', widths: [10], header: ['Дата'], rows: [] },
      ]),
    );
    expect([...files.keys()]).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]);
    expect(files.get('xl/workbook.xml')).toContain('<sheet name="Люди" sheetId="1" r:id="rId1"/>');
    // В имени листа нельзя []: — заменяются пробелами.
    expect(files.get('xl/workbook.xml')).toContain('name="Чеки   1 "');
    const sheet = files.get('xl/worksheets/sheet1.xml')!;
    expect(sheet).toContain('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Имя</t></is></c>');
    expect(sheet).toContain('Ali &amp; &lt;Bek&gt;');
    expect(sheet).toContain('<c r="B2" s="2"><v>45000</v></c>');
    expect(sheet).toContain('<c r="B3" s="3"><v>45000</v></c>');
  });

  it('месяц отчёта — календарный по Ташкенту', () => {
    // 31 декабря 20:30 UTC — в Ташкенте уже 1 января.
    const range = monthRange(undefined, new Date('2026-12-31T20:30:00Z'));
    expect(range.label).toBe('2027-01');
    expect(range.from.toISOString()).toBe('2026-12-31T19:00:00.000Z');
    expect(monthRange('2026-12', new Date()).to.toISOString()).toBe('2026-12-31T19:00:00.000Z');
  });
});
