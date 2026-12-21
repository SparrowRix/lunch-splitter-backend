import type { Api } from 'grammy';

export const MENU_BUTTON_TEXT = 'Ilova';

/**
 * Кнопка меню в личке с ботом должна вести на текущий адрес Mini App.
 * Раньше адрес задавался вручную и после смены домена остался старым
 * (sslip.io без сертификата → ERR_SSL_PROTOCOL_ERROR), поэтому сверяем при запуске.
 * Возвращает true, если кнопку пришлось поменять.
 */
export async function syncMenuButton(
  api: Pick<Api, 'getChatMenuButton' | 'setChatMenuButton'>,
  domain: string,
): Promise<boolean> {
  const url = `https://${domain.replace(/^https?:\/\//, '').replace(/\/+$/, '')}/`;
  const current = await api.getChatMenuButton();
  if (current.type === 'web_app' && current.web_app.url === url && current.text === MENU_BUTTON_TEXT) {
    return false;
  }
  await api.setChatMenuButton({ menu_button: { type: 'web_app', text: MENU_BUTTON_TEXT, web_app: { url } } });
  return true;
}
