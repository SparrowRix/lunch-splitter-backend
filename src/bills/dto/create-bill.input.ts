export interface CardInput {
  /** Номер карты; пробелы и дефисы допускаются, хранится 16 цифр. */
  number: string;
  holder?: string;
  bank?: string;
}

/**
 * Кто заплатил. Существующий человек группы (участник Telegram или ранее
 * добавленный гость) выбирается по userId; новый внешний плательщик — по имени,
 * для него создаётся гость в этой группе; гость, добавленный в этом же чеке, —
 * по guestKey.
 */
export type PayerInput = { userId: string } | { fullName: string } | { guestKey: string };

export interface GuestInput {
  /** Временный ключ гостя в рамках запроса; по нему гостя указывают в позициях. */
  key: string;
  fullName: string;
  /**
   * Username гостя в Telegram («@ali» или «ali»). Когда человек с таким username
   * появится (откроет Mini App, нажмёт кнопку, напишет в группе), чеки гостя
   * перейдут к нему — см. GroupsService.upsertUser.
   */
  username?: string;
}

export interface BillItemShareInput {
  /** userId участника группы или key нового гостя из `guests`. */
  participant: string;
  ratio?: number;
}

export interface BillItemInput {
  name: string;
  quantity?: number;
  /** Цена строки целиком, в сумах. */
  totalPrice: number;
  /** «Umumiy» в Mini App: на всех поровну; в «Sevimli taomlar» не попадает. */
  shared?: boolean;
  shares: BillItemShareInput[];
}

export interface CreateBillInput {
  groupId: string;
  createdByUserId?: string;
  /** Ключ идемпотентности (uuid) от клиента: повтор запроса вернёт уже созданный чек. */
  clientRequestId?: string;
  /** Чек сразу уйдёт в группу: если приложение упадёт раньше, он дошлётся при запуске. */
  queuePublish?: boolean;
  payer: PayerInput;
  /**
   * Карта плательщика — не обязательна. null — чек без карты; не передана — берётся
   * сохранённая у плательщика, а если её нет, чек тоже остаётся без карты.
   */
  payerCard?: CardInput | null;
  /** Сохранить карту как карту плательщика по умолчанию (по умолчанию true). */
  saveCardAsDefault?: boolean;
  serviceFeePercent: number;
  /** «Итого к оплате» из чека; см. SplitInput.receiptTotal. */
  receiptTotal?: number;
  receiptImageUrl?: string;
  guests?: GuestInput[];
  items: BillItemInput[];
}
