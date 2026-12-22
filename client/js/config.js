/**
 * Адрес игрового сервера (WebSocket).
 *
 * Приоритет: параметр ?ws=... → сохранённое значение → авто-определение.
 *
 * По умолчанию клиент подключается к тому же адресу, с которого открыт сам
 * (сервер «Крокодилки» раздаёт и клиент, и WebSocket на одном порту).
 * Если клиент и сервер размещены на разных хостингах — задай адрес сервера
 * константой SERVER_URL ниже, кнопкой «Адрес сервера» или параметром ?ws=...
 */

const SERVER_URL = ''; // например: 'wss://krokodilka.example.com'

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

  if (SERVER_URL) return SERVER_URL;

  // Тот же адрес, с которого открыт клиент (клиент и сервер на одном хостинге)
  return `${location.protocol === 'https:' ? 'wss://' : 'ws://'}${location.host}`;
}

export const WS_URL = resolveWsUrl();

export function saveServerUrl(url) {
  const clean = String(url || '').trim();
  if (!clean) return;
  localStorage.setItem('krok_server', clean);
}
