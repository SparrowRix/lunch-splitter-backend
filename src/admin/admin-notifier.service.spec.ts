import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import type { Api } from 'grammy';
import { AdminNotifier } from './admin-notifier.service';

describe('AdminNotifier', () => {
  let dir: string;
  const sendMessage = jest.fn();
  const api = { sendMessage } as unknown as Api;

  const create = (env: Record<string, string>, withApi: Api | null = api) =>
    new AdminNotifier(withApi, new ConfigService({ RECEIPT_IMAGES_DIR: join(dir, 'receipts'), ...env }));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lunch-admin-'));
    sendMessage.mockReset().mockResolvedValue({});
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('пишет владельцу; одно и то же событие — не чаще заданного интервала', async () => {
    const notifier = create({ ADMIN_CHAT_ID: '42' });
    expect(await notifier.notify('error:GET /api/me', 'Ошибка сервера')).toBe(true);
    expect(await notifier.notify('error:GET /api/me', 'Ошибка сервера')).toBe(false);
    expect(await notifier.notify('publish', 'Чек не отправлен')).toBe(true);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[0]).toEqual([42, '⚠️ Lunch Splitter\nОшибка сервера']);
  });

  it('адресат по умолчанию — получатель копий базы; без адресата или бота молчит', async () => {
    expect(await create({ BACKUP_CHAT_ID: '7' }).notify('x', 'текст')).toBe(true);
    expect(sendMessage.mock.calls[0][0]).toBe(7);
    expect(await create({}).notify('x', 'текст')).toBe(false);
    expect(await create({ ADMIN_CHAT_ID: '42' }, null).notify('x', 'текст')).toBe(false);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('сбой отправки не роняет вызывающего', async () => {
    sendMessage.mockRejectedValue(new Error('403: bot was blocked'));
    await expect(create({ ADMIN_CHAT_ID: '42' }).notify('x', 'текст')).resolves.toBe(false);
  });

  it('после штатной остановки молчит, после обрыва — сообщает о падении с причиной', async () => {
    const marker = join(dir, '.running');
    const first = create({ ADMIN_CHAT_ID: '42' });
    first.onApplicationBootstrap();
    expect(existsSync(marker)).toBe(true);
    first.onApplicationShutdown();
    expect(existsSync(marker)).toBe(false);

    // Штатный перезапуск (обновление): метки нет — сообщения нет.
    const second = create({ ADMIN_CHAT_ID: '42' });
    second.onApplicationBootstrap();
    expect(sendMessage).not.toHaveBeenCalled();

    // Необработанная ошибка: причина попадает в метку, процесс «падает» без остановки.
    (process as NodeJS.EventEmitter).emit('uncaughtExceptionMonitor', new Error('база недоступна'), 'uncaughtException');
    expect(readFileSync(marker, 'utf8')).toContain('база недоступна');
    process.removeAllListeners('uncaughtExceptionMonitor');

    create({ ADMIN_CHAT_ID: '42' }).onApplicationBootstrap();
    await new Promise((resolve) => setImmediate(resolve));
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][1]).toContain('аварийно завершилось');
    expect(sendMessage.mock.calls[0][1]).toContain('база недоступна');
    process.removeAllListeners('uncaughtExceptionMonitor');
  });
});
