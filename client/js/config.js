/**
 * Адрес игрового сервера (WebSocket).
 *
 * Приоритет: параметр ?ws=... → сохранённое значение → авто-определение.
 * Для продакшена замени SERVER_URL на адрес своего сервера, например:
 *   wss://krokodilka.example.com
 */

const SERVER_URL = 'ws://localhost:8080'; // ← адрес по умолчанию для локального запуска

function resolveWsUrl() {
  const fromParam = new URLSearchParams(location.search).get('ws');
  if (fromParam) return fromParam;

  const saved = localStorage.getItem('krok_server');
  if (saved) return saved;

  const local =
    location.hostname === 'localhost' ||
    location.hostname === '127.0.0.1' ||
    location.hostname === '0.0.0.0';
  if (local) return `ws://${location.hostname}:8080`;

  return SERVER_URL;
}

export const WS_URL = resolveWsUrl();

export function saveServerUrl(url) {
  const clean = String(url || '').trim();
  if (!clean) return;
  localStorage.setItem('krok_server', clean);
}
