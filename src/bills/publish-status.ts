/**
 * Что известно об отправке таблицы в группу: SENT — сообщение есть, PENDING — бот
 * отправляет или повторит сам, FAILED — не отправлена, UNKNOWN — связь пропала, когда
 * запрос уже ушёл, и таблица могла дойти.
 */
export type PublishStatus = 'SENT' | 'PENDING' | 'FAILED' | 'UNKNOWN';

export function publishStatus(bill: { summaryMessageId: number | null; publishState: string | null }): PublishStatus {
  if (bill.summaryMessageId !== null) return 'SENT';
  if (bill.publishState === 'QUEUED' || bill.publishState === 'SENDING') return 'PENDING';
  return bill.publishState === 'UNKNOWN' ? 'UNKNOWN' : 'FAILED';
}

/** Отправить ещё раз вручную можно, только когда бот сам уже не пробует. */
export function canResend(status: PublishStatus): boolean {
  return status === 'FAILED' || status === 'UNKNOWN';
}
