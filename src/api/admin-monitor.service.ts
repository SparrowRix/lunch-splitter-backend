import { readdir, stat, statfs } from 'node:fs/promises';
import { freemem, totalmem, uptime as hostUptime } from 'node:os';
import { resolve } from 'node:path';
import { connect } from 'node:tls';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma';
import { ReceiptRecognitionService } from '../receipts';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Ночная копия старше этого — «Holat» жёлтый: значит, ночью она не сделалась. */
const BACKUP_STALE_MS = 30 * HOUR_MS;
/** Срок сертификата меняется раз в месяцы — спрашиваем не чаще раза в 6 часов. */
const CERT_CACHE_MS = 6 * HOUR_MS;
const TASHKENT_OFFSET_MS = 5 * HOUR_MS;

export type HealthStatus = 'ok' | 'warn' | 'error';

/**
 * Данные «Admin panel»: здоровье (ошибки за час, копия базы), сервер (память, диск,
 * база, сертификат), использование (группы, люди, чеки) и журнал. Память и диск —
 * хоста: в контейнере /proc/meminfo и файловая система те же.
 */
@Injectable()
export class AdminMonitorService {
  private readonly startedAt = new Date();
  private readonly backupDir: string | null;
  private readonly domain: string | null;
  private cert: { at: number; validTo: string | null } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly recognition: ReceiptRecognitionService,
    config: ConfigService,
  ) {
    const dir = config.get<string>('BACKUP_DIR');
    this.backupDir = dir ? resolve(dir) : null;
    this.domain = config.get<string>('DOMAIN') || null;
  }

  /** Для строки на главной: светофор и число ошибок/предупреждений за час. */
  async status(): Promise<{ status: HealthStatus; errors1h: number; warns1h: number; backupStale: boolean }> {
    const since = new Date(Date.now() - HOUR_MS);
    const [errors1h, warns1h, backup] = await Promise.all([
      this.prisma.appEvent.count({ where: { level: 'ERROR', createdAt: { gte: since } } }),
      this.prisma.appEvent.count({ where: { level: 'WARN', createdAt: { gte: since } } }),
      this.lastBackup(),
    ]);
    const backupStale = backup !== null && Date.now() - new Date(backup.at).getTime() > BACKUP_STALE_MS;
    const status: HealthStatus = errors1h > 0 ? 'error' : warns1h > 0 || backupStale ? 'warn' : 'ok';
    return { status, errors1h, warns1h, backupStale };
  }

  /** Вкладка «Holat». */
  async overview() {
    const now = Date.now();
    const week = new Date(now - 7 * DAY_MS);
    const month = new Date(now - 30 * DAY_MS);
    const twoWeeks = new Date(now - 14 * DAY_MS);
    const [status, disk, backup, certValidTo, dbSize, counts, recentBills, groups] = await Promise.all([
      this.status(),
      this.disk(),
      this.lastBackup(),
      this.certificate(),
      this.prisma.$queryRaw<{ size: bigint }[]>`select pg_database_size(current_database()) as size`,
      Promise.all([
        this.prisma.group.count(),
        this.prisma.bill.groupBy({ by: ['groupId'], where: { createdAt: { gte: month } } }),
        this.prisma.user.count({ where: { telegramId: { not: null } } }),
        this.prisma.user.count({ where: { telegramId: null } }),
        this.prisma.bill.count(),
        this.prisma.bill.count({ where: { createdAt: { gte: week } } }),
        this.prisma.billPayment.count({ where: { status: 'PENDING' } }),
      ]),
      this.prisma.bill.findMany({ where: { createdAt: { gte: twoWeeks } }, select: { createdAt: true } }),
      this.prisma.group.findMany({
        select: {
          title: true,
          _count: { select: { bills: true, members: { where: { isActive: true, isGroupMember: true } } } },
          bills: { orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } },
        },
      }),
    ]);
    const [groupCount, activeGroups, users, guests, bills, bills7d, pendingPayments] = counts;
    const memTotal = totalmem();

    return {
      health: status,
      app: {
        startedAt: this.startedAt.toISOString(),
        uptimeSec: Math.round(process.uptime()),
        hostUptimeSec: Math.round(hostUptime()),
      },
      server: {
        memTotal,
        memUsed: memTotal - freemem(),
        diskTotal: disk?.total ?? null,
        diskUsed: disk?.used ?? null,
        dbBytes: Number(dbSize[0]?.size ?? 0),
        backup,
        recognition: this.recognition.enabled,
        certValidTo,
      },
      usage: {
        groups: groupCount,
        activeGroups30d: activeGroups.length,
        users,
        guests,
        bills,
        bills7d,
        pendingPayments,
        billsByDay: billsByDay(recentBills.map((b) => b.createdAt), now),
      },
      groups: groups
        .map((g) => ({
          title: g.title,
          members: g._count.members,
          bills: g._count.bills,
          lastBillAt: g.bills[0]?.createdAt.toISOString() ?? null,
        }))
        .sort((a, b) => b.bills - a.bills),
    };
  }

  /** Вкладка «Xatolar va fikrlar». Просмотр отмечает отзывы прочитанными. */
  async events() {
    const now = Date.now();
    const day = new Date(now - DAY_MS);
    const week = new Date(now - 7 * DAY_MS);
    const [errors24h, warns24h, events, recognitions, feedback] = await Promise.all([
      this.prisma.appEvent.count({ where: { level: 'ERROR', createdAt: { gte: day } } }),
      this.prisma.appEvent.count({ where: { level: 'WARN', createdAt: { gte: day } } }),
      this.prisma.appEvent.findMany({
        where: { source: { not: 'recognition' } },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: { id: true, level: true, source: true, message: true, createdAt: true },
      }),
      this.prisma.appEvent.findMany({
        where: { source: 'recognition', createdAt: { gte: week } },
        select: { meta: true },
      }),
      this.prisma.feedback.findMany({
        orderBy: { createdAt: 'desc' },
        take: 30,
        include: { user: { select: { fullName: true, username: true, telegramId: true } } },
      }),
    ]);

    const outcomes = { ok: 0, error: 0, unavailable: 0, limit: 0 };
    let okMs = 0;
    for (const { meta } of recognitions) {
      const m = (meta ?? {}) as { outcome?: keyof typeof outcomes; ms?: number };
      if (m.outcome && m.outcome in outcomes) outcomes[m.outcome] += 1;
      if (m.outcome === 'ok' && typeof m.ms === 'number') okMs += m.ms;
    }
    const unread = feedback.filter((f) => f.readAt === null).map((f) => f.id);
    if (unread.length > 0) {
      await this.prisma.feedback.updateMany({ where: { id: { in: unread } }, data: { readAt: new Date() } });
    }

    return {
      errors24h,
      warns24h,
      newFeedback: unread.length,
      events: events.map((e) => ({ ...e, id: e.id.toString(), createdAt: e.createdAt.toISOString() })),
      recognition: { ...outcomes, avgMs: outcomes.ok > 0 ? Math.round(okMs / outcomes.ok) : null },
      feedback: feedback.map((f) => ({
        id: f.id,
        kind: f.kind,
        text: f.text,
        groupTitle: f.groupTitle,
        createdAt: f.createdAt.toISOString(),
        isNew: f.readAt === null,
        name: f.user.fullName,
        username: f.user.username,
        telegramId: f.user.telegramId === null ? null : Number(f.user.telegramId),
      })),
    };
  }

  private async disk(): Promise<{ total: number; used: number } | null> {
    try {
      const fs = await statfs(process.cwd());
      const total = fs.blocks * fs.bsize;
      return { total, used: total - fs.bavail * fs.bsize };
    } catch {
      return null;
    }
  }

  /** Самая свежая копия базы (deploy/backups смонтирована в BACKUP_DIR только для чтения). */
  private async lastBackup(): Promise<{ at: string; bytes: number } | null> {
    if (!this.backupDir) return null;
    try {
      const names = (await readdir(this.backupDir)).filter((n) => /^lunch-.*\.dump$/.test(n));
      let best: { at: number; bytes: number } | null = null;
      for (const name of names) {
        const info = await stat(resolve(this.backupDir, name));
        if (!best || info.mtimeMs > best.at) best = { at: info.mtimeMs, bytes: info.size };
      }
      return best ? { at: new Date(best.at).toISOString(), bytes: best.bytes } : null;
    } catch {
      return null;
    }
  }

  /** До какого числа действует HTTPS-сертификат сайта (null — не узнали). */
  private async certificate(): Promise<string | null> {
    if (!this.domain) return null;
    if (this.cert && Date.now() - this.cert.at < CERT_CACHE_MS) return this.cert.validTo;
    const validTo = await new Promise<string | null>((done) => {
      const socket = connect({ host: this.domain!, port: 443, servername: this.domain!, timeout: 5000 }, () => {
        const raw = socket.getPeerCertificate()?.valid_to;
        socket.end();
        done(raw ? new Date(raw).toISOString() : null);
      });
      socket.on('error', () => done(null));
      socket.on('timeout', () => {
        socket.destroy();
        done(null);
      });
    });
    this.cert = { at: Date.now(), validTo };
    return validTo;
  }
}

/** Чеки по дням (по Ташкенту) за последние 14 дней, старые первыми; дни без чеков — 0. */
export function billsByDay(dates: Date[], now: number): { day: string; count: number }[] {
  const key = (ms: number) => new Date(ms + TASHKENT_OFFSET_MS).toISOString().slice(0, 10);
  const days = Array.from({ length: 14 }, (_, i) => key(now - (13 - i) * DAY_MS));
  const counts = new Map(days.map((d) => [d, 0]));
  for (const date of dates) {
    const d = key(date.getTime());
    if (counts.has(d)) counts.set(d, counts.get(d)! + 1);
  }
  return days.map((day) => ({ day, count: counts.get(day)! }));
}
