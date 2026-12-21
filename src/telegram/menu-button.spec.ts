import { syncMenuButton } from './menu-button';

function fakeApi(current: unknown) {
  return {
    getChatMenuButton: jest.fn().mockResolvedValue(current),
    setChatMenuButton: jest.fn().mockResolvedValue(true),
  };
}

describe('syncMenuButton', () => {
  it('меняет старый адрес на текущий домен', async () => {
    const api = fakeApi({ type: 'web_app', text: 'Ilova', web_app: { url: 'https://old.sslip.io/' } });
    await expect(syncMenuButton(api as never, 'lunch.example.uz')).resolves.toBe(true);
    expect(api.setChatMenuButton).toHaveBeenCalledWith({
      menu_button: { type: 'web_app', text: 'Ilova', web_app: { url: 'https://lunch.example.uz/' } },
    });
  });

  it('ставит кнопку, если её не было', async () => {
    const api = fakeApi({ type: 'default' });
    await expect(syncMenuButton(api as never, 'https://lunch.example.uz/')).resolves.toBe(true);
    expect(api.setChatMenuButton).toHaveBeenCalledTimes(1);
  });

  it('ничего не делает, если адрес уже верный', async () => {
    const api = fakeApi({ type: 'web_app', text: 'Ilova', web_app: { url: 'https://lunch.example.uz/' } });
    await expect(syncMenuButton(api as never, 'lunch.example.uz')).resolves.toBe(false);
    expect(api.setChatMenuButton).not.toHaveBeenCalled();
  });
});
