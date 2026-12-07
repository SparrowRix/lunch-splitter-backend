import { CardCipher, CardCipherError } from './domain/card-cipher';

/**
 * Шифр номеров карт с ключом из CARD_ENCRYPTION_KEY. Обычные функции, а не
 * провайдер Nest: ими пользуются и сервисы, и функции внутри транзакций, и
 * скрипты из scripts/. Ключ читается при первом обращении — к этому моменту
 * ConfigModule (или dotenv в скриптах) уже загрузил .env в process.env.
 */
let cached: { key: string; cipher: CardCipher } | undefined;

export function cardCipher(): CardCipher {
  const key = process.env.CARD_ENCRYPTION_KEY ?? '';
  if (!key) {
    throw new CardCipherError('Не задан CARD_ENCRYPTION_KEY (ключ шифрования номеров карт): openssl rand -hex 32');
  }
  if (cached?.key !== key) cached = { key, cipher: new CardCipher(key) };
  return cached.cipher;
}

/** Номер карты → строка для базы. */
export function encryptCardNumber(cardNumber: string): string {
  return cardCipher().encrypt(cardNumber);
}

/** Строка из базы → номер карты. */
export function decryptCardNumber(stored: string): string;
export function decryptCardNumber(stored: string | null): string | null;
export function decryptCardNumber(stored: string | null): string | null {
  return stored === null ? null : cardCipher().decrypt(stored);
}

/** Хеш номера для поиска карты и уникальности (user_cards.number_hash). */
export function cardNumberHash(cardNumber: string): string {
  return cardCipher().hash(cardNumber);
}
