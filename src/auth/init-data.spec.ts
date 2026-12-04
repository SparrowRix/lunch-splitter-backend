import { InitDataError, signInitData, validateInitData } from './init-data';

const TOKEN = '123456:TEST-token';
const NOW = new Date('2026-12-04T12:00:00Z');
const authDate = String(Math.floor(NOW.getTime() / 1000) - 60);
const user = JSON.stringify({ id: 42, first_name: 'Ali', username: 'ali' });

describe('validateInitData', () => {
  it('принимает данные, подписанные токеном бота', () => {
    const raw = signInitData({ user, auth_date: authDate, query_id: 'AAA', start_param: 'grp' }, TOKEN);
    const result = validateInitData(raw, TOKEN, 3600, NOW);
    expect(result.user).toMatchObject({ id: 42, first_name: 'Ali' });
    expect(result.startParam).toBe('grp');
    expect(result.authDate.getTime()).toBe(Number(authDate) * 1000);
  });

  it('не зависит от порядка полей в строке', () => {
    const raw = `auth_date=${authDate}&user=${encodeURIComponent(user)}`;
    const signed = signInitData({ user, auth_date: authDate }, TOKEN);
    const hash = new URLSearchParams(signed).get('hash');
    expect(() => validateInitData(`${raw}&hash=${hash}`, TOKEN, 3600, NOW)).not.toThrow();
  });

  it.each([
    ['чужой токен', () => signInitData({ user, auth_date: authDate }, '999:OTHER')],
    ['подменённый пользователь', () => signInitData({ user, auth_date: authDate }, TOKEN).replace('Ali', 'Bob')],
    ['без hash', () => `user=${encodeURIComponent(user)}&auth_date=${authDate}`],
    ['устаревшая', () => signInitData({ user, auth_date: String(Number(authDate) - 7200) }, TOKEN)],
    ['без пользователя', () => signInitData({ auth_date: authDate }, TOKEN)],
  ])('%s → ошибка', (_, make) => {
    expect(() => validateInitData(make(), TOKEN, 3600, NOW)).toThrow(InitDataError);
  });
});
