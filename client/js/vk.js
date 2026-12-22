/**
 * Интеграция с VK через vk-bridge (подключён CDN-скриптом в index.html).
 * Приложение полноценно работает и в обычном браузере —
 * тогда все VK-функции просто недоступны.
 */

const bridge = typeof window !== 'undefined' ? (window.vkBridge || null) : null;

export const isVk = () => !!bridge;

/** Сообщаем клиенту VK, что приложение готово. */
export async function vkInit() {
  if (!bridge) return false;
  try {
    await bridge.send('VKWebAppInit');
    return true;
  } catch (e) {
    return false;
  }
}

/** Профиль игрока из VK (имя и аватар). */
export async function vkProfile() {
  if (!bridge) return null;
  try {
    const u = await bridge.send('VKWebAppGetUserInfo');
    return {
      name: `${u.first_name || ''} ${u.last_name || ''}`.trim(),
      avatar: u.photo_100 || '',
    };
  } catch (e) {
    return null;
  }
}

/** Поделиться результатом на стене VK. */
export async function vkShare(text) {
  if (!bridge) return false;
  try {
    await bridge.send('VKWebAppShowWallPostBox', { message: text });
    return true;
  } catch (e) {
    return false;
  }
}
