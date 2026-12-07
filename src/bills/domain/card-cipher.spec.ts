import { CardCipher, CardCipherError, isEncryptedCard } from './card-cipher';

const KEY = '0f'.repeat(32);
const CARD = '8600123456789012';

describe('CardCipher', () => {
  const cipher = new CardCipher(KEY);

  it('шифрует и расшифровывает номер', () => {
    const stored = cipher.encrypt(CARD);
    expect(stored).toMatch(/^enc:v1:[A-Za-z0-9_-]+$/);
    expect(stored).not.toContain(CARD);
    expect(stored.length).toBeLessThanOrEqual(255);
    expect(cipher.decrypt(stored)).toBe(CARD);
  });

  it('один и тот же номер каждый раз шифруется по-разному, а хеш у него один', () => {
    expect(cipher.encrypt(CARD)).not.toBe(cipher.encrypt(CARD));
    expect(cipher.hash(CARD)).toBe(cipher.hash(CARD));
    expect(cipher.hash(CARD)).toMatch(/^[0-9a-f]{64}$/);
    expect(cipher.hash(CARD)).not.toBe(cipher.hash('9860123456789012'));
  });

  it('с другим ключом номер не расшифровывается, и хеш другой', () => {
    const other = new CardCipher('a1'.repeat(32));
    expect(() => other.decrypt(cipher.encrypt(CARD))).toThrow(CardCipherError);
    expect(other.hash(CARD)).not.toBe(cipher.hash(CARD));
  });

  it('подменённая строка отклоняется', () => {
    const stored = cipher.encrypt(CARD);
    const flipped = stored.slice(0, -1) + (stored.endsWith('A') ? 'B' : 'A');
    expect(() => cipher.decrypt(flipped)).toThrow(CardCipherError);
    expect(() => cipher.decrypt('enc:v1:AAAA')).toThrow(CardCipherError);
  });

  it('номер, записанный до шифрования, возвращается как есть', () => {
    expect(isEncryptedCard(CARD)).toBe(false);
    expect(isEncryptedCard(cipher.encrypt(CARD))).toBe(true);
    expect(cipher.decrypt(CARD)).toBe(CARD);
  });

  it('требует ключ из 64 hex-знаков', () => {
    expect(() => new CardCipher('')).toThrow(CardCipherError);
    expect(() => new CardCipher('abc')).toThrow(CardCipherError);
    expect(() => new CardCipher('z'.repeat(64))).toThrow(CardCipherError);
  });
});
