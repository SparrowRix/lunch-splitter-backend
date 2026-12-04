import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const WINDOW_MS = 60 * 60 * 1000;

/**
 * Не больше N распознаваний в час на пользователя: каждый вызов модели стоит
 * денег. Счётчик в памяти процесса — для одного экземпляра сервера этого хватает.
 */
@Injectable()
export class RecognitionRateLimiter {
  private readonly limit: number;
  private readonly calls = new Map<string, number[]>();

  constructor(config: ConfigService) {
    this.limit = Number(config.get('RECEIPT_RECOGNITION_PER_HOUR') ?? 20);
  }

  /** true — можно; false — лимит исчерпан. Удачная попытка сразу засчитывается. */
  tryAcquire(userId: string, now = Date.now()): boolean {
    const recent = (this.calls.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
    if (recent.length >= this.limit) {
      this.calls.set(userId, recent);
      return false;
    }
    recent.push(now);
    this.calls.set(userId, recent);
    return true;
  }
}
