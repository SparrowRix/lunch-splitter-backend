import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma';

const EXTENSIONS: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MEDIA_TYPES: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
/** Имя файла: «<userId>_<imageId>.<ext>» — так видно, кто загрузил, без таблицы в базе. */
const FILE_NAME = /^[0-9a-f-]{36}_[0-9a-f-]{36}\.(jpg|png|webp)$/;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Фото, которое так и не прикрепили к чеку (форму закрыли), живёт сутки. */
const UNCLAIMED_MS = DAY_MS;

/**
 * Снимки распознанных чеков на диске (RECEIPT_IMAGES_DIR). Сохраняются при
 * распознавании, прикрепляются к чеку при его создании (bills.receipt_image_url —
 * имя файла) и видны в «Chek tafsiloti». Хранятся RECEIPT_IMAGE_DAYS дней (90):
 * спорную позицию проверяют в первые дни, а дольше это лишние данные на сервере.
 */
@Injectable()
export class ReceiptImageStore implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReceiptImageStore.name);
  private readonly dir: string;
  private readonly retentionMs: number;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    this.dir = resolve(config.get<string>('RECEIPT_IMAGES_DIR') || 'data/receipts');
    const days = Number(config.get<string>('RECEIPT_IMAGE_DAYS') || 90);
    this.retentionMs = (Number.isFinite(days) && days > 0 ? days : 90) * DAY_MS;
  }

  onModuleInit(): void {
    // Уборка раз в сутки и вскоре после запуска; процесс таймер не держит.
    const run = () => void this.cleanup().catch((error) => this.logger.warn(`Уборка фото чеков: ${String(error)}`));
    setTimeout(run, 60_000).unref();
    this.timer = setInterval(run, DAY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Сохраняет фото и возвращает его id — Mini App пришлёт его при создании чека. */
  async save(userId: string, image: Buffer, mediaType: string): Promise<string | null> {
    const extension = EXTENSIONS[mediaType];
    if (!extension) return null;
    const id = randomUUID();
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, `${userId}_${id}.${extension}`), image);
    return id;
  }

  /** Имя файла фото, если его загрузил этот человек; иначе null. */
  async claim(userId: string, imageId: string): Promise<string | null> {
    for (const extension of Object.values(EXTENSIONS)) {
      const name = `${userId}_${imageId}.${extension}`;
      if (FILE_NAME.test(name) && (await this.exists(name))) return name;
    }
    return null;
  }

  async read(fileName: string): Promise<{ data: Buffer; mediaType: string } | null> {
    if (!FILE_NAME.test(fileName)) return null;
    try {
      const data = await readFile(join(this.dir, fileName));
      return { data, mediaType: MEDIA_TYPES[fileName.slice(fileName.lastIndexOf('.') + 1)] };
    } catch {
      return null;
    }
  }

  /**
   * Удаляет фото старше срока хранения (и отвязывает их от чеков) и фото, которые
   * за сутки не прикрепили ни к одному чеку (или чей чек удалили).
   */
  async cleanup(now = new Date()): Promise<number> {
    let names: string[];
    try {
      names = (await readdir(this.dir)).filter((name) => FILE_NAME.test(name));
    } catch {
      return 0; // папки ещё нет — фото не сохраняли
    }
    if (names.length === 0) return 0;
    const attached = new Set(
      (
        await this.prisma.bill.findMany({
          where: { receiptImageUrl: { in: names } },
          select: { receiptImageUrl: true },
        })
      ).map((bill) => bill.receiptImageUrl),
    );

    const removed: string[] = [];
    for (const name of names) {
      const age = now.getTime() - (await stat(join(this.dir, name))).mtimeMs;
      if (age > this.retentionMs || (!attached.has(name) && age > UNCLAIMED_MS)) {
        await unlink(join(this.dir, name));
        removed.push(name);
      }
    }
    if (removed.length > 0) {
      await this.prisma.bill.updateMany({ where: { receiptImageUrl: { in: removed } }, data: { receiptImageUrl: null } });
      this.logger.log(`Удалено фото чеков: ${removed.length}`);
    }
    return removed.length;
  }

  private async exists(name: string): Promise<boolean> {
    try {
      return (await stat(join(this.dir, name))).isFile();
    } catch {
      return false;
    }
  }
}
