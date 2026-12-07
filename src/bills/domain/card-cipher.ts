import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Шифрование номеров карт в базе.
 *
 * Номер хранится как `enc:v1:<base64url(iv | шифртекст | тег)>` (AES-256-GCM,
 * случайный iv на каждую запись), поэтому одинаковые номера дают разные строки.
 * Для поиска и уникальности («у человека нет двух одинаковых карт») рядом лежит
 * HMAC-SHA256 номера — по нему номер не восстановить без ключа.
 *
 * Ключ шифрования и ключ HMAC выводятся из одного мастер-ключа (HKDF), чтобы
 * один и тот же секрет не использовался в двух алгоритмах.
 */
const PREFIX = 'enc:v1:';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

export class CardCipherError extends Error {}

export class CardCipher {
  private readonly encKey: Buffer;
  private readonly macKey: Buffer;

  /** masterKeyHex — 32 байта в hex (64 знака): `openssl rand -hex 32`. */
  constructor(masterKeyHex: string) {
    if (!/^[0-9a-f]{64}$/i.test(masterKeyHex)) {
      throw new CardCipherError('CARD_ENCRYPTION_KEY должен быть 64 hex-знака (openssl rand -hex 32)');
    }
    const master = Buffer.from(masterKeyHex, 'hex');
    this.encKey = Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'lunch-splitter/card/enc/v1', 32));
    this.macKey = Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'lunch-splitter/card/mac/v1', 32));
  }

  encrypt(cardNumber: string): string {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv('aes-256-gcm', this.encKey, iv);
    const body = Buffer.concat([cipher.update(cardNumber, 'utf8'), cipher.final()]);
    return PREFIX + Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url');
  }

  /**
   * Строка без префикса — номер, записанный до включения шифрования: возвращается
   * как есть (такие строки шифрует CardEncryptionService при запуске).
   */
  decrypt(stored: string): string {
    if (!isEncryptedCard(stored)) return stored;
    const raw = Buffer.from(stored.slice(PREFIX.length), 'base64url');
    if (raw.length <= IV_LENGTH + TAG_LENGTH) throw new CardCipherError('Повреждённый номер карты в базе');
    const decipher = createDecipheriv('aes-256-gcm', this.encKey, raw.subarray(0, IV_LENGTH));
    decipher.setAuthTag(raw.subarray(raw.length - TAG_LENGTH));
    try {
      return Buffer.concat([
        decipher.update(raw.subarray(IV_LENGTH, raw.length - TAG_LENGTH)),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new CardCipherError('Номер карты не расшифровывается: другой CARD_ENCRYPTION_KEY или данные повреждены');
    }
  }

  /** HMAC номера (hex, 64 знака): одинаков для одинаковых номеров. */
  hash(cardNumber: string): string {
    return createHmac('sha256', this.macKey).update(cardNumber, 'utf8').digest('hex');
  }
}

export function isEncryptedCard(stored: string): boolean {
  return stored.startsWith(PREFIX);
}
