import { Lang } from './lang';

/**
 * Тексты, которые видит один человек, — на его языке: личные сообщения бота,
 * ответы на нажатия кнопок и то, что API отдаёт в Mini App (ошибки, подсказки
 * распознавания, подписи графика). Общее для всей группы — таблица чека, подпись
 * под ней и кнопки в группе — остаётся на узбекском (см. telegram/bill-caption.ts).
 */
export type ConfirmResult = 'CONFIRMED' | 'ALREADY_PAID' | 'IS_PAYER' | 'NOT_PARTICIPANT' | 'BILL_NOT_FOUND';

export const ERROR_CODES = [
  'CARD_NUMBER_INVALID',
  'CARD_LIMIT',
  'CARD_NOT_FOUND',
  'CARD_NOT_YOURS',
  'GUEST_USERNAME_INVALID',
  'PERSON_TWICE_IN_BILL',
  'GROUP_NOT_FOUND',
  'NOT_GROUP_MEMBER',
  'BILL_NOT_FOUND',
  'BILL_EDIT_FORBIDDEN',
  'BILL_CLOSED',
  'BILL_RESEND_FORBIDDEN',
  'BILL_MAYBE_SENT',
  'BILL_HAS_PAYMENTS',
  'BILL_PAYER_LOCKED',
  'ONLY_PAYER',
  'NOT_DEBTOR',
  'SETTLE_NOTHING',
  'SETTLE_OTHER_OWES_MORE',
  'SETTLE_AMOUNT_CHANGED',
  'RECOGNITION_OFF',
  'RECOGNITION_RATE_LIMIT',
  'IMAGE_TOO_LARGE',
  'RECEIPT_UNREADABLE_IMAGE',
  'RECEIPT_MISCONFIGURED',
  'RECEIPT_BUSY',
  'RECEIPT_DOWN',
  'RECEIPT_REFUSED',
  'RECEIPT_TOO_LONG',
  'RECEIPT_UNPARSABLE',
  'RECEIPT_IMAGE_GONE',
  'REPORT_START_BOT',
  'TOPIC_UNKNOWN',
  'FEEDBACK_UNAVAILABLE',
  'FEEDBACK_RATE_LIMIT',
  'ADMIN_ONLY',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export type ErrorParams = Record<string, string | number>;

export interface Texts {
  /** Валюта после суммы: «45 000 so‘m». */
  currency: string;
  /** «3 dona» — столько штук позиции съел человек. */
  pieces: (n: number) => string;
  /** Подписи графика статистики: дни недели с воскресенья и месяцы с января. */
  weekdays: readonly string[];
  months: readonly string[];
  bot: {
    greeting: string;
    /** Надпись кнопки «To‘ladim» в личке (значок ⛔/✅ добавляется отдельно). */
    payButton: string;
    confirm: Record<ConfirmResult, string>;
    alreadyPaidAmount: (amount: string) => string;
    myAmountSent: string;
    startBotFirst: string;
    cannotMessage: string;
    billTitle: string;
    yourShare: string;
    copyHint: string;
    /** То же для чека без карты: копировать можно только сумму. */
    copyHintNoCard: string;
    receiptTitle: string;
    receiptTo: string;
    receiptFor: (date: string) => string;
    receiptAmount: string;
    /** Чек исправили после оплаты: сообщение о разнице и кнопка «уладили». */
    adjustTitle: (date: string) => string;
    adjustPaid: string;
    adjustNow: string;
    adjustOwe: (amount: string, payer: string) => string;
    adjustRefund: (amount: string, payer: string) => string;
    adjustButton: string;
    adjustDone: string;
    adjustNothing: string;
  };
  /** То, что видит вся группа: таблица-PNG, подпись, кнопки, ответы на команды. */
  group: {
    title: string;
    payer: string;
    card: string;
    participant: string;
    dishes: string;
    service: (percent: string) => string;
    toPay: string;
    payerBadge: string;
    serviceFee: (percent: string) => string;
    total: string;
    edited: string;
    guest: string;
    /** «farq +2 300» — рядом с оплатившим, чья сумма изменилась после правки. */
    difference: string;
    /** «Kiritdi: Jovid» — кто внёс чек, если не плательщик. */
    createdBy: string;
    /** Приветствие, когда бота добавили в группу (buildWelcome). */
    welcome: string;
    welcomePhoto: string;
    welcomeStart: string;
    welcomeAdmin: string;
    allPaid: string;
    paidProgress: (paid: number, count: number) => string;
    paidSummary: (count: number) => string;
    andMore: (count: number) => string;
    paidButton: string;
    appButton: string;
    myAmountButton: string;
    cancelled: string;
    openApp: string;
    appNotConfigured: string;
    obetiInTopic: string;
    obetiAdminsOnly: string;
    obetiDone: string;
  };
  /** Отчёт за месяц в Excel. */
  report: {
    fileName: (month: string) => string;
    caption: (group: string, month: string) => string;
    sheetPeople: string;
    sheetBills: string;
    person: string;
    lunches: string;
    spent: string;
    timesPaid: string;
    paidTotal: string;
    stillOwes: string;
    date: string;
    payer: string;
    billTotal: string;
    eaters: string;
    returned: string;
    dishes: string;
    totalRow: string;
  };
  receipt: {
    notReceipt: string;
    firstItemsOnly: (n: number) => string;
    skippedLines: (n: number) => string;
    pricesUnreadable: string;
    feeDerived: (percent: number) => string;
    totalLessThanItems: string;
    totalDiffers: (total: number, expected: number) => string;
    aiNote: (note: string) => string;
  };
  errors: Record<ErrorCode, (params: ErrorParams) => string>;
}

const uz: Texts = {
  currency: 'so‘m',
  pieces: (n) => `${n} dona`,
  weekdays: ['Ya', 'Du', 'Se', 'Ch', 'Pa', 'Ju', 'Sh'],
  months: ['Yan', 'Fev', 'Mar', 'Apr', 'May', 'Iyn', 'Iyl', 'Avg', 'Sen', 'Okt', 'Noy', 'Dek'],
  bot: {
    greeting: 'Salom! Men tushlik cheklarini bo‘lishib hisoblayman. Meni ishxona guruhiga qo‘shing.',
    payButton: 'To‘ladim',
    confirm: {
      CONFIRMED: '✅ To‘lov tasdiqlandi. Rahmat!',
      ALREADY_PAID: 'Siz ushbu chek uchun to‘lovni allaqachon tasdiqlagansiz',
      IS_PAYER: 'Bu chekni o‘zingiz to‘lagansiz — sizdan qarz yo‘q',
      NOT_PARTICIPANT: 'Siz bu tushlik ishtirokchilari ro‘yxatida yo‘qsiz',
      BILL_NOT_FOUND: 'Chek topilmadi',
    },
    alreadyPaidAmount: (amount) => `Siz bu chek uchun ${amount} so‘m to‘lovni allaqachon tasdiqlagansiz`,
    myAmountSent: '📩 Summangiz botdan shaxsiy xabarda yuborildi',
    startBotFirst: 'Botga shaxsiy xabarda /start yozing, so‘ng tugmani qayta bosing',
    cannotMessage: 'Xabar yuborib bo‘lmadi, keyinroq urinib ko‘ring',
    billTitle: 'Tushlik hisobi',
    yourShare: 'Sizning ulushingiz',
    copyHint: 'Summa va kartani pastdagi tugmalar bilan nusxalang. Pulni o‘tkazgach, «To‘ladim» tugmasini bosing.',
    copyHintNoCard: 'Karta raqami yo‘q — qanday to‘lashni to‘lovchidan so‘rang. Pulni bergach, «To‘ladim» tugmasini bosing.',
    receiptTitle: 'To‘lovingiz tasdiqlandi',
    receiptTo: 'Kimga',
    receiptFor: (date) => `Nima uchun: tushlik ${date}`,
    receiptAmount: 'Qancha',
    adjustTitle: (date) => `Tushlik cheki o‘zgartirildi · ${date}`,
    adjustPaid: 'Siz to‘lagansiz',
    adjustNow: 'Yangi summa',
    adjustOwe: (amount, payer) => `Farq: ${payer}ga yana ${amount} so‘m o‘tkazishingiz kerak.`,
    adjustRefund: (amount, payer) => `Farq: ${payer} sizga ${amount} so‘m qaytarishi kerak.`,
    adjustButton: '✅ Farq to‘g‘irlandi',
    adjustDone: '✅ Farq to‘g‘irlangan deb belgilandi',
    adjustNothing: 'Bu chek bo‘yicha to‘g‘irlanadigan farq yo‘q',
  },
  group: {
    title: 'Tushlik hisobi',
    payer: 'To‘lovchi',
    card: 'Karta',
    participant: 'Ishtirokchi',
    dishes: 'Taomlar',
    service: (percent) => `Xizmat ${percent}%`,
    toPay: 'To‘lashi kerak',
    payerBadge: 'to‘lovchi',
    serviceFee: (percent) => `Xizmat haqi ${percent}%`,
    total: 'Jami',
    edited: 'o‘zgartirildi',
    guest: 'mehmon',
    difference: 'farq',
    createdBy: 'Kiritdi',
    welcome: '👋 Salom! Men tushlik chekini bo‘lib, kim kimga qancha qarzligini hisoblab beraman.',
    welcomePhoto: 'Chekni rasmidan o‘qiy olaman.',
    welcomeStart: 'Boshlash uchun «📱 Ilova» tugmasini bosing.',
    welcomeAdmin: 'Meni administrator qiling — shunda guruh a’zolarini ko‘raman.',
    allPaid: '🎉 Hamma to‘ladi!',
    paidProgress: (paid, count) => `To‘ladi: ${paid}/${count}. Pulni o‘tkazgach, «To‘ladim» tugmasini bosing.`,
    paidSummary: (count) => `✅ To‘lagan: ${count} kishi`,
    andMore: (count) => `⛔ … va yana ${count} kishi`,
    paidButton: 'To‘ladim',
    appButton: '📱 Ilova',
    myAmountButton: '📋 Mening summam',
    cancelled: '❌ <b>Chek bekor qilindi</b>',
    openApp: 'Yangi chek qo‘shish va qarzlarni ko‘rish uchun ilovani oching:',
    appNotConfigured: 'Ilova hali sozlanmagan (MINI_APP_SHORT_NAME).',
    obetiInTopic: 'Bu buyruqni cheklar yuboriladigan mavzu ichida yuboring.',
    obetiAdminsOnly: 'Bu buyruq faqat guruh administratorlari uchun.',
    obetiDone: 'Tayyor: tushlik cheklari endi shu mavzuga yuboriladi.',
  },
  report: {
    fileName: (month) => `tushlik-${month}.xlsx`,
    caption: (group, month) => `📊 ${group}: ${month} oyi hisoboti`,
    sheetPeople: 'Odamlar',
    sheetBills: 'Cheklar',
    person: 'Ishtirokchi',
    lunches: 'Tushliklar',
    spent: 'Sarflagan, so‘m',
    timesPaid: 'Necha marta to‘lagan',
    paidTotal: 'To‘lagan cheklari, so‘m',
    stillOwes: 'Hali qarzi, so‘m',
    date: 'Sana',
    payer: 'To‘lovchi',
    billTotal: 'Jami, so‘m',
    eaters: 'Ishtirokchilar',
    returned: 'Qaytardi',
    dishes: 'Taomlar',
    totalRow: 'Jami',
  },
  receipt: {
    notReceipt: 'Rasmda chek topilmadi',
    firstItemsOnly: (n) => `Faqat birinchi ${n} ta pozitsiya olindi`,
    skippedLines: (n) => `${n} ta qatorni o‘qib bo‘lmadi — tekshirib, qo‘lda qo‘shing`,
    pricesUnreadable: 'Taomlar narxini o‘qib bo‘lmadi',
    feeDerived: (percent) => `Xizmat haqi foizi chekda yo‘q — ${percent}% deb hisoblandi`,
    totalLessThanItems: 'Chekdagi jami taomlar yig‘indisidan kam — narxlarni tekshiring',
    totalDiffers: (total, expected) =>
      `Chekdagi jami (${total}) hisoblangandan (${expected}) farq qiladi — biror pozitsiya noto‘g‘ri o‘qilgan bo‘lishi mumkin`,
    aiNote: (note) => `AI izohi: ${note}`,
  },
  errors: {
    CARD_NUMBER_INVALID: () => 'Karta raqami 16 ta raqamdan iborat bo‘lishi kerak',
    CARD_LIMIT: ({ max }) => `Ko‘pi bilan ${max} ta karta saqlash mumkin`,
    CARD_NOT_FOUND: () => 'Karta topilmadi',
    CARD_NOT_YOURS: () => 'Boshqa ishtirokchining kartasini faqat uning o‘zi qo‘sha oladi',
    GUEST_USERNAME_INVALID: () => 'Telegram username noto‘g‘ri: @ dan keyin 4–32 ta lotin harfi, raqam yoki _',
    PERSON_TWICE_IN_BILL: () => 'Bir odam chekka ikki marta qo‘shilgan',
    GROUP_NOT_FOUND: () => 'Guruh topilmadi',
    NOT_GROUP_MEMBER: () => 'Siz bu guruh a’zosi emassiz',
    BILL_NOT_FOUND: () => 'Chek topilmadi',
    BILL_EDIT_FORBIDDEN: () => 'Chekni faqat uni yaratgan odam yoki to‘lovchi o‘zgartira oladi',
    BILL_CLOSED: () => 'Chek yopilgan: hamma to‘lagan. Uni o‘zgartirib bo‘lmaydi',
    BILL_RESEND_FORBIDDEN: () => 'Chekni guruhga faqat uni yaratgan odam yoki to‘lovchi qayta yubora oladi',
    BILL_MAYBE_SENT: () => 'Chek guruhga yetib borgan bo‘lishi mumkin — avval guruhni tekshiring',
    BILL_HAS_PAYMENTS: () => 'Kimdir allaqachon to‘lagan — chekni o‘chirib bo‘lmaydi',
    BILL_PAYER_LOCKED: () => 'Kimdir allaqachon to‘lagan — to‘lovchini o‘zgartirib bo‘lmaydi',
    ONLY_PAYER: () => 'Faqat to‘lovchi belgilay oladi',
    NOT_DEBTOR: () => 'Bu odam chekda qarzdor emas',
    SETTLE_NOTHING: () => 'Bu odamga to‘lanmagan qarzingiz yo‘q',
    SETTLE_OTHER_OWES_MORE: () => 'O‘zaro hisobda u sizga ko‘proq qarz — hisobni u yopadi',
    SETTLE_AMOUNT_CHANGED: () => 'Qarzlar o‘zgardi — summani qayta tekshiring',
    RECOGNITION_OFF: () => 'Chekni o‘qish sozlanmagan',
    RECOGNITION_RATE_LIMIT: () => 'Bir soatda juda ko‘p urinish — keyinroq qayta urinib ko‘ring',
    FEEDBACK_UNAVAILABLE: () => 'Fikrni hozir yuborib bo‘lmadi — birozdan keyin urinib ko‘ring',
    FEEDBACK_RATE_LIMIT: () => 'Bir soatda 5 tadan ortiq fikr yuborib bo‘lmaydi — keyinroq yozing',
    ADMIN_ONLY: () => 'Bu bo‘lim faqat ilova egasi uchun',
    IMAGE_TOO_LARGE: () => 'Rasm juda katta (5 MB dan ortiq)',
    RECEIPT_UNREADABLE_IMAGE: () => 'Rasmni o‘qib bo‘lmadi — boshqa rasm yuboring',
    RECEIPT_MISCONFIGURED: () => 'Chekni o‘qish xizmati noto‘g‘ri sozlangan',
    RECEIPT_BUSY: () => 'Xizmat band — birozdan so‘ng urinib ko‘ring',
    RECEIPT_DOWN: () => 'Chekni o‘qish xizmati vaqtincha ishlamayapti',
    RECEIPT_REFUSED: () => 'Bu rasmni o‘qib bo‘lmadi',
    RECEIPT_TOO_LONG: () => 'Chek juda uzun — qismlarga bo‘lib suratga oling',
    RECEIPT_UNPARSABLE: () => 'Chekni o‘qib bo‘lmadi',
    RECEIPT_IMAGE_GONE: () => 'Chek rasmi saqlanmagan yoki muddati o‘tgan',
    REPORT_START_BOT: () => 'Bot sizga yoza olmaydi: botni oching, /start bosing va qayta urinib ko‘ring',
    TOPIC_UNKNOWN: () => 'Bot bu mavzuni bilmaydi. Mavzu ichida biror xabar yozing va qayta urinib ko‘ring',
  },
};

const ru: Texts = {
  currency: 'сум',
  pieces: (n) => `${n} шт.`,
  weekdays: ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'],
  months: ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'],
  bot: {
    greeting: 'Привет! Я делю счёт за обед между коллегами. Добавьте меня в рабочую группу.',
    payButton: 'Оплатил',
    confirm: {
      CONFIRMED: '✅ Оплата подтверждена. Спасибо!',
      ALREADY_PAID: 'Вы уже подтвердили оплату по этому чеку',
      IS_PAYER: 'Этот чек оплатили вы — долга у вас нет',
      NOT_PARTICIPANT: 'Вас нет в списке участников этого обеда',
      BILL_NOT_FOUND: 'Чек не найден',
    },
    alreadyPaidAmount: (amount) => `Вы уже подтвердили оплату ${amount} сум по этому чеку`,
    myAmountSent: '📩 Ваша сумма отправлена в личные сообщения от бота',
    startBotFirst: 'Напишите боту /start в личные сообщения и нажмите кнопку ещё раз',
    cannotMessage: 'Не удалось отправить сообщение, попробуйте позже',
    billTitle: 'Счёт за обед',
    yourShare: 'Ваша доля',
    copyHint: 'Скопируйте сумму и карту кнопками ниже. После перевода нажмите «Оплатил».',
    copyHintNoCard: 'Номера карты нет — спросите у плательщика, как вернуть деньги. После этого нажмите «Оплатил».',
    receiptTitle: 'Ваша оплата подтверждена',
    receiptTo: 'Кому',
    receiptFor: (date) => `За что: обед ${date}`,
    receiptAmount: 'Сколько',
    adjustTitle: (date) => `Чек за обед изменён · ${date}`,
    adjustPaid: 'Вы оплатили',
    adjustNow: 'Новая сумма',
    adjustOwe: (amount, payer) => `Разница: вам нужно доплатить ${amount} сум. Получатель: ${payer}.`,
    adjustRefund: (amount, payer) => `Разница: ${payer} должен вернуть вам ${amount} сум.`,
    adjustButton: '✅ Разница улажена',
    adjustDone: '✅ Отмечено: разница улажена',
    adjustNothing: 'По этому чеку нет разницы, которую нужно уладить',
  },
  group: {
    title: 'Счёт за обед',
    payer: 'Плательщик',
    card: 'Карта',
    participant: 'Участник',
    dishes: 'Блюда',
    service: (percent) => `Сервис ${percent}%`,
    toPay: 'К оплате',
    payerBadge: 'плательщик',
    serviceFee: (percent) => `Обслуживание ${percent}%`,
    total: 'Итого',
    edited: 'изменён',
    guest: 'гость',
    difference: 'разница',
    createdBy: 'Внёс',
    welcome: '👋 Привет! Я делю чек за обед и считаю, кто кому сколько должен.',
    welcomePhoto: 'Умею читать чек с фото.',
    welcomeStart: 'Чтобы начать, нажмите кнопку «📱 Приложение».',
    welcomeAdmin: 'Сделайте меня администратором — тогда я увижу участников группы.',
    allPaid: '🎉 Все оплатили!',
    paidProgress: (paid, count) => `Оплатили: ${paid}/${count}. После перевода нажмите «Оплатил».`,
    paidSummary: (count) => `✅ Оплатили: ${count} чел.`,
    andMore: (count) => `⛔ … и ещё ${count} чел.`,
    paidButton: 'Оплатил',
    appButton: '📱 Приложение',
    myAmountButton: '📋 Моя сумма',
    cancelled: '❌ <b>Чек отменён</b>',
    openApp: 'Откройте приложение, чтобы добавить чек и посмотреть долги:',
    appNotConfigured: 'Приложение ещё не настроено (MINI_APP_SHORT_NAME).',
    obetiInTopic: 'Отправьте эту команду внутри темы, куда должны приходить чеки.',
    obetiAdminsOnly: 'Эта команда только для администраторов группы.',
    obetiDone: 'Готово: чеки за обед теперь приходят в эту тему.',
  },
  report: {
    fileName: (month) => `obedy-${month}.xlsx`,
    caption: (group, month) => `📊 ${group}: отчёт за ${month}`,
    sheetPeople: 'Люди',
    sheetBills: 'Чеки',
    person: 'Участник',
    lunches: 'Обедов',
    spent: 'Потратил, сум',
    timesPaid: 'Сколько раз платил',
    paidTotal: 'Оплатил чеков, сум',
    stillOwes: 'Ещё должен, сум',
    date: 'Дата',
    payer: 'Плательщик',
    billTotal: 'Итого, сум',
    eaters: 'Участников',
    returned: 'Вернули',
    dishes: 'Блюда',
    totalRow: 'Итого',
  },
  receipt: {
    notReceipt: 'На фото не найден чек',
    firstItemsOnly: (n) => `Взяты только первые ${n} позиций`,
    skippedLines: (n) => `Не удалось прочитать строк: ${n} — проверьте и добавьте вручную`,
    pricesUnreadable: 'Не удалось прочитать цены блюд',
    feeDerived: (percent) => `Процента обслуживания в чеке нет — посчитан как ${percent}%`,
    totalLessThanItems: 'Итог в чеке меньше суммы блюд — проверьте цены',
    totalDiffers: (total, expected) =>
      `Итог в чеке (${total}) отличается от расчётного (${expected}) — возможно, какая-то позиция прочитана неверно`,
    aiNote: (note) => `Примечание ИИ: ${note}`,
  },
  errors: {
    CARD_NUMBER_INVALID: () => 'Номер карты должен состоять из 16 цифр',
    CARD_LIMIT: ({ max }) => `Можно сохранить не больше ${max} карт`,
    CARD_NOT_FOUND: () => 'Карта не найдена',
    CARD_NOT_YOURS: () => 'Карту другого участника может добавить только он сам',
    GUEST_USERNAME_INVALID: () => 'Неверный username Telegram: после @ — 4–32 латинские буквы, цифры или _',
    PERSON_TWICE_IN_BILL: () => 'Один и тот же человек добавлен в чек дважды',
    GROUP_NOT_FOUND: () => 'Группа не найдена',
    NOT_GROUP_MEMBER: () => 'Вы не участник этой группы',
    BILL_NOT_FOUND: () => 'Чек не найден',
    BILL_EDIT_FORBIDDEN: () => 'Изменить чек может только тот, кто его создал, или плательщик',
    BILL_CLOSED: () => 'Чек закрыт: все оплатили. Изменить его нельзя',
    BILL_RESEND_FORBIDDEN: () => 'Отправить чек в группу ещё раз может только тот, кто его создал, или плательщик',
    BILL_MAYBE_SENT: () => 'Возможно, чек уже дошёл до группы — сначала проверьте группу',
    BILL_HAS_PAYMENTS: () => 'Кто-то уже оплатил — удалить чек нельзя',
    BILL_PAYER_LOCKED: () => 'Кто-то уже оплатил — сменить плательщика нельзя',
    ONLY_PAYER: () => 'Отмечать может только плательщик',
    NOT_DEBTOR: () => 'Этот человек не должен по чеку',
    SETTLE_NOTHING: () => 'У вас нет неоплаченных долгов этому человеку',
    SETTLE_OTHER_OWES_MORE: () => 'По взаимозачёту он должен вам больше — закрыть расчёт должен он',
    SETTLE_AMOUNT_CHANGED: () => 'Долги изменились — проверьте сумму ещё раз',
    RECOGNITION_OFF: () => 'Распознавание чеков не настроено',
    RECOGNITION_RATE_LIMIT: () => 'Слишком много попыток за час — попробуйте позже',
    FEEDBACK_UNAVAILABLE: () => 'Не удалось отправить отзыв — попробуйте чуть позже',
    FEEDBACK_RATE_LIMIT: () => 'Не больше 5 отзывов в час — напишите позже',
    ADMIN_ONLY: () => 'Этот раздел — только для владельца приложения',
    IMAGE_TOO_LARGE: () => 'Фото слишком большое (больше 5 МБ)',
    RECEIPT_UNREADABLE_IMAGE: () => 'Не удалось прочитать фото — отправьте другое',
    RECEIPT_MISCONFIGURED: () => 'Сервис распознавания чеков настроен неверно',
    RECEIPT_BUSY: () => 'Сервис занят — попробуйте чуть позже',
    RECEIPT_DOWN: () => 'Сервис распознавания чеков временно не работает',
    RECEIPT_REFUSED: () => 'Это фото прочитать не удалось',
    RECEIPT_TOO_LONG: () => 'Чек слишком длинный — сфотографируйте по частям',
    RECEIPT_UNPARSABLE: () => 'Не удалось прочитать чек',
    RECEIPT_IMAGE_GONE: () => 'Фото чека не сохранено или срок его хранения истёк',
    REPORT_START_BOT: () => 'Бот не может вам написать: откройте бота, нажмите /start и попробуйте снова',
    TOPIC_UNKNOWN: () => 'Бот не знает эту тему. Напишите в ней любое сообщение и попробуйте снова',
  },
};

const en: Texts = {
  currency: 'UZS',
  pieces: (n) => `${n} pcs`,
  weekdays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  bot: {
    greeting: 'Hi! I split lunch bills between colleagues. Add me to your work group.',
    payButton: 'I paid',
    confirm: {
      CONFIRMED: '✅ Payment confirmed. Thank you!',
      ALREADY_PAID: 'You have already confirmed payment for this bill',
      IS_PAYER: 'You paid this bill yourself — you owe nothing',
      NOT_PARTICIPANT: 'You are not on the list for this lunch',
      BILL_NOT_FOUND: 'Bill not found',
    },
    alreadyPaidAmount: (amount) => `You have already confirmed a payment of ${amount} UZS for this bill`,
    myAmountSent: '📩 Your amount was sent to you in a private message from the bot',
    startBotFirst: 'Send /start to the bot in a private chat, then tap the button again',
    cannotMessage: 'Could not send the message, please try again later',
    billTitle: 'Lunch bill',
    yourShare: 'Your share',
    copyHint: 'Copy the amount and the card with the buttons below. After the transfer, tap “I paid”.',
    copyHintNoCard: 'No card number — ask the payer how to pay them back. Once done, tap “I paid”.',
    receiptTitle: 'Your payment is confirmed',
    receiptTo: 'To',
    receiptFor: (date) => `For: lunch on ${date}`,
    receiptAmount: 'Amount',
    adjustTitle: (date) => `Lunch bill changed · ${date}`,
    adjustPaid: 'You paid',
    adjustNow: 'New amount',
    adjustOwe: (amount, payer) => `Difference: you need to transfer ${amount} UZS more to ${payer}.`,
    adjustRefund: (amount, payer) => `Difference: ${payer} needs to return ${amount} UZS to you.`,
    adjustButton: '✅ Difference settled',
    adjustDone: '✅ Marked: difference settled',
    adjustNothing: 'There is no difference to settle on this bill',
  },
  group: {
    title: 'Lunch bill',
    payer: 'Paid by',
    card: 'Card',
    participant: 'Person',
    dishes: 'Dishes',
    service: (percent) => `Service ${percent}%`,
    toPay: 'To pay',
    payerBadge: 'payer',
    serviceFee: (percent) => `Service charge ${percent}%`,
    total: 'Total',
    edited: 'edited',
    guest: 'guest',
    difference: 'difference',
    createdBy: 'Entered by',
    welcome: '👋 Hi! I split the lunch bill and work out who owes whom.',
    welcomePhoto: 'I can read the receipt from a photo.',
    welcomeStart: 'To get started, tap the “📱 App” button.',
    welcomeAdmin: 'Make me an administrator so I can see the group members.',
    allPaid: '🎉 Everyone has paid!',
    paidProgress: (paid, count) => `Paid: ${paid}/${count}. After the transfer, tap “I paid”.`,
    paidSummary: (count) => `✅ Paid: ${count}`,
    andMore: (count) => `⛔ … and ${count} more`,
    paidButton: 'I paid',
    appButton: '📱 App',
    myAmountButton: '📋 My amount',
    cancelled: '❌ <b>Bill cancelled</b>',
    openApp: 'Open the app to add a bill and see the debts:',
    appNotConfigured: 'The app is not set up yet (MINI_APP_SHORT_NAME).',
    obetiInTopic: 'Send this command inside the topic where the bills should go.',
    obetiAdminsOnly: 'This command is for group administrators only.',
    obetiDone: 'Done: lunch bills will now be posted in this topic.',
  },
  report: {
    fileName: (month) => `lunch-${month}.xlsx`,
    caption: (group, month) => `📊 ${group}: report for ${month}`,
    sheetPeople: 'People',
    sheetBills: 'Bills',
    person: 'Person',
    lunches: 'Lunches',
    spent: 'Spent, UZS',
    timesPaid: 'Times paid',
    paidTotal: 'Bills paid, UZS',
    stillOwes: 'Still owes, UZS',
    date: 'Date',
    payer: 'Paid by',
    billTotal: 'Total, UZS',
    eaters: 'People',
    returned: 'Paid back',
    dishes: 'Dishes',
    totalRow: 'Total',
  },
  receipt: {
    notReceipt: 'No receipt found in the photo',
    firstItemsOnly: (n) => `Only the first ${n} items were taken`,
    skippedLines: (n) => `Could not read ${n} line(s) — check and add them manually`,
    pricesUnreadable: 'Could not read the dish prices',
    feeDerived: (percent) => `No service percentage on the receipt — calculated as ${percent}%`,
    totalLessThanItems: 'The receipt total is less than the sum of dishes — check the prices',
    totalDiffers: (total, expected) =>
      `The receipt total (${total}) differs from the calculated one (${expected}) — an item may have been misread`,
    aiNote: (note) => `AI note: ${note}`,
  },
  errors: {
    CARD_NUMBER_INVALID: () => 'The card number must be 16 digits',
    CARD_LIMIT: ({ max }) => `You can save up to ${max} cards`,
    CARD_NOT_FOUND: () => 'Card not found',
    CARD_NOT_YOURS: () => 'Only the member themselves can add their card',
    GUEST_USERNAME_INVALID: () => 'Invalid Telegram username: 4–32 Latin letters, digits or _ after @',
    PERSON_TWICE_IN_BILL: () => 'The same person is added to the bill twice',
    GROUP_NOT_FOUND: () => 'Group not found',
    NOT_GROUP_MEMBER: () => 'You are not a member of this group',
    BILL_NOT_FOUND: () => 'Bill not found',
    BILL_EDIT_FORBIDDEN: () => 'Only the person who created the bill or the payer can change it',
    BILL_CLOSED: () => 'The bill is closed: everyone has paid. It can no longer be changed',
    BILL_RESEND_FORBIDDEN: () => 'Only the person who created the bill or the payer can send it to the group again',
    BILL_MAYBE_SENT: () => 'The bill may already have reached the group — check the group first',
    BILL_HAS_PAYMENTS: () => 'Someone has already paid — the bill cannot be deleted',
    BILL_PAYER_LOCKED: () => 'Someone has already paid — the payer cannot be changed',
    ONLY_PAYER: () => 'Only the payer can mark this',
    NOT_DEBTOR: () => 'This person owes nothing on this bill',
    SETTLE_NOTHING: () => 'You have no unpaid debts to this person',
    SETTLE_OTHER_OWES_MORE: () => 'After netting they owe you more — they should settle up',
    SETTLE_AMOUNT_CHANGED: () => 'The debts have changed — check the amount again',
    RECOGNITION_OFF: () => 'Receipt scanning is not set up',
    RECOGNITION_RATE_LIMIT: () => 'Too many attempts in an hour — try again later',
    FEEDBACK_UNAVAILABLE: () => 'Could not send your feedback — try again a bit later',
    FEEDBACK_RATE_LIMIT: () => 'No more than 5 messages an hour — write again later',
    ADMIN_ONLY: () => 'This section is for the app owner only',
    IMAGE_TOO_LARGE: () => 'The photo is too large (over 5 MB)',
    RECEIPT_UNREADABLE_IMAGE: () => 'Could not read the photo — send another one',
    RECEIPT_MISCONFIGURED: () => 'The receipt scanning service is misconfigured',
    RECEIPT_BUSY: () => 'The service is busy — try again shortly',
    RECEIPT_DOWN: () => 'The receipt scanning service is temporarily unavailable',
    RECEIPT_REFUSED: () => 'This photo could not be read',
    RECEIPT_TOO_LONG: () => 'The receipt is too long — photograph it in parts',
    RECEIPT_UNPARSABLE: () => 'Could not read the receipt',
    RECEIPT_IMAGE_GONE: () => 'The receipt photo was not saved or has expired',
    REPORT_START_BOT: () => 'The bot cannot message you: open the bot, press /start and try again',
    TOPIC_UNKNOWN: () => 'The bot does not know this topic. Post any message in it and try again',
  },
};

const TEXTS: Record<Lang, Texts> = { uz, ru, en };

export function texts(lang: Lang): Texts {
  return TEXTS[lang];
}

export function errorText(lang: Lang, code: ErrorCode, params: ErrorParams = {}): string {
  return TEXTS[lang].errors[code](params);
}
