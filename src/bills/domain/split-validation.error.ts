/** Ошибка во входных данных чека; сообщение показывается пользователю в Mini App. */
export class SplitValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SplitValidationError';
  }
}
