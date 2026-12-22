'use strict';

/**
 * «Крокодилка» — игровой сервер (VK Mini App «нарисуй и угадай»).
 *
 * Отвечает за: комнаты по 4-значному коду, ротацию художников,
 * выбор слов, синхронизацию холста, проверку догадок, счёт и таймеры.
 *
 * Зависимости: только `ws`.
 */

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { pickWordOptions, normalize } = require('./words');

// ---------- Конфигурация ----------
const PORT = process.env.PORT || 8080;
const CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 10;
const CHOOSE_TIME = 15;       // сек на выбор слова
const TURN_END_TIME = 6;       // сек на экран итогов хода
const DISCONNECT_GRACE = 90;   // сек до удаления отключившегося игрока
const ARTIST_GRACE = 12;       // сек офлайна художника до конца хода
const EMPTY_ROOM_TTL = 60;     // сек до удаления пустой комнаты
const ROOM_TTL = 15 * 60;      // максимальная жизнь комнаты, сек
const LOG_W = 1000;            // логическая ширина холста
const LOG_H = 750;             // логическая высота холста
const MAX_POINTS_PER_MSG = 128;   // максимум точек в одном штрихе
const MAX_CANVAS_ITEMS = 6000;    // максимум элементов холста в комнате
const GUESS_COOLDOWN = 250;    // мс между догадками одного игрока
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const rooms = new Map(); // code -> room

// ---------- Утилиты ----------
const uid = () => crypto.randomUUID();
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function sendTo(ws, obj) {
  if (ws && ws.readyState === ws.OPEN) {
    try { ws.send(JSON.stringify(obj)); } catch (e) { /* игнорируем */ }
  }
}

function broadcast(room, obj, filter) {
  for (const p of room.players.values()) {
    if (filter && !filter(p)) continue;
    sendTo(p.ws, obj);
  }
}

function sysChat(room, text) {
  broadcast(room, { t: 'chat', kind: 'system', text });
}

function maskWord(word) {
  if (!word) return '';
  return word
    .split('')
    .map((ch) => (/[а-яёa-z]/i.test(ch) ? '•' : ch === ' ' ? '  ' : ch))
    .join(' ');
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

// ---------- Комнаты и игроки ----------

function newRoom() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
  } while (rooms.has(code));

  const room = {
    code,
    players: new Map(), // id -> player
    hostId: null,
    phase: 'lobby', // lobby | word_choosing | drawing | turn_end | game_over
    settings: { drawTime: 90, roundsPerPlayer: 2 },
    queue: [],           // очередь художников (id игроков)
    totalTurns: 0,
    turnNo: 0,
    artistId: null,
    word: null,
    category: null,
    wordOptions: [],
    timeLeft: 0,
    tickTimer: null,
    canvas: [],           // [{id,c,s,p}]
    usedWords: new Set(),
    createdAt: Date.now(),
    lastActivity: Date.now(),
    emptySince: null,
  };
  rooms.set(code, room);
  room.tickTimer = setInterval(() => tick(room), 1000);
  log('room created', code);
  return room;
}

function destroyRoom(room) {
  if (room.tickTimer) clearInterval(room.tickTimer);
  rooms.delete(room.code);
  log('room removed', room.code);
}

function newPlayer(name, avatar) {
  return {
    id: uid(),
    name: String(name || 'Игрок').trim().slice(0, 24) || 'Игрок',
    avatar: String(avatar || '').slice(0, 400),
    online: true,
    score: 0,
    hasGuessed: false,
    lastGuessAt: 0,
    ws: null,
    removeTimer: null,
    artistTimer: null,
  };
}

function addPlayer(room, ws, name, avatar) {
  const p = newPlayer(name, avatar);
  p.ws = ws;
  ws.playerId = p.id;
  ws.roomCode = room.code;
  room.players.set(p.id, p);
  if (!room.hostId) room.hostId = p.id;
  return p;
}

/** Полное состояние для конкретного игрока (слово видно только «своим»). */
function personalState(room, p) {
  const isArtist = p.id === room.artistId;
  const revealWord =
    isArtist || p.hasGuessed || room.phase === 'turn_end' || room.phase === 'game_over';
  const players = [...room.players.values()].map((x) => ({
    id: x.id,
    name: x.name,
    avatar: x.avatar,
    online: x.online,
    score: x.score,
    hasGuessed: x.hasGuessed,
    host: x.id === room.hostId,
    artist: x.id === room.artistId,
  }));
  return {
    t: 'state',
    code: room.code,
    you: p.id,
    hostId: room.hostId,
    phase: room.phase,
    settings: room.settings,
    players,
    artistId: room.artistId,
    word: revealWord ? room.word : null,
    masked: revealWord ? null : maskWord(room.word),
    category: room.phase === 'drawing' ? room.category : null,
    turn: { no: room.turnNo, total: room.totalTurns },
    timeLeft: Math.max(0, room.timeLeft),
    minPlayers: MIN_PLAYERS,
    maxPlayers: MAX_PLAYERS,
  };
}

function broadcastState(room) {
  for (const p of room.players.values()) {
    if (!p.online) continue;
    sendTo(p.ws, personalState(room, p));
  }
}

function validPoints(p) {
  if (!Array.isArray(p) || !p.length || p.length > MAX_POINTS_PER_MSG) return null;
  const out = [];
  for (const pt of p) {
    if (!Array.isArray(pt) || pt.length < 2) return null;
    const x = Number(pt[0]);
    const y = Number(pt[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    out.push([Math.round(clamp(x, 0, LOG_W)), Math.round(clamp(y, 0, LOG_H))]);
  }
  return out;
}

// ---------- Игровой поток ----------

function startGame(room) {
  // Выгоняем офлайн-игроков
  for (const [id, p] of [...room.players]) {
    if (!p.online) removePlayer(room, id, true);
  }
  if (room.players.size < MIN_PLAYERS) return false;

  for (const p of room.players.values()) {
    p.score = 0;
    p.hasGuessed = false;
  }
  room.usedWords.clear();
  room.canvas = [];

  const ids = [...room.players.keys()];
  // Перемешиваем порядок художников
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  room.queue = [];
  for (let r = 0; r < room.settings.roundsPerPlayer; r++) room.queue.push(...ids);
  room.totalTurns = room.queue.length;
  room.turnNo = 0;
  room.word = null;
  room.category = null;

  sysChat(room, 'Игра началась! Удачи.');
  beginTurn(room);
  return true;
}

function beginTurn(room) {
  const artistId = room.queue.shift();
  if (!artistId || !room.players.has(artistId)) {
    // Художник успел выйти — берём следующего
    if (room.queue.length) return beginTurn(room);
    return gameOver(room);
  }
  room.turnNo++;
  room.artistId = artistId;
  room.word = null;
  room.category = null;
  room.wordOptions = pickWordOptions(room.usedWords);
  room.canvas = [];
  room.phase = 'word_choosing';
  room.timeLeft = CHOOSE_TIME;

  for (const p of room.players.values()) p.hasGuessed = false;

  const artist = room.players.get(artistId);
  sysChat(room, `Слово загадывает ${artist.name}`);
  sendTo(artist.ws, { t: 'word_options', options: room.wordOptions, timeLeft: CHOOSE_TIME });
  broadcastState(room);
  broadcast(room, { t: 'canvas', strokes: [] });
}

function chooseWord(room, idx) {
  if (room.phase !== 'word_choosing') return;
  const opt = room.wordOptions[clamp(idx | 0, 0, room.wordOptions.length - 1)];
  if (!opt) return;
  room.word = opt.word;
  room.category = opt.category;
  room.usedWords.add(opt.word);
  room.phase = 'drawing';
  room.timeLeft = room.settings.drawTime;
  room.canvas = [];
  sysChat(room, 'Слово выбрано. Начинаем рисовать!');
  broadcastState(room);
  broadcast(room, { t: 'canvas', strokes: [] });
}

function endTurn(room, reason) {
  if (room.phase !== 'drawing' && room.phase !== 'word_choosing') return;
  const word = room.word || (room.wordOptions[0] && room.wordOptions[0].word) || '';
  const guessed = [...room.players.values()]
    .filter((p) => p.hasGuessed)
    .map((p) => ({ id: p.id, name: p.name, score: p.score }));
  room.phase = 'turn_end';
  room.timeLeft = TURN_END_TIME;
  broadcast(room, { t: 'turn_end', word, category: room.category, reason, guessed });
  broadcastState(room);
}

function nextTurn(room) {
  if (room.queue.length && room.players.size >= MIN_PLAYERS) beginTurn(room);
  else gameOver(room);
}

function gameOver(room) {
  room.phase = 'game_over';
  room.timeLeft = 0;
  const results = [...room.players.values()]
    .sort((a, b) => b.score - a.score)
    .map((p, i) => ({ place: i + 1, id: p.id, name: p.name, avatar: p.avatar, score: p.score }));
  sysChat(room, 'Игра окончена!');
  broadcast(room, { t: 'game_over', results });
  broadcastState(room);
}

function handleGuess(room, player, text) {
  if (room.phase !== 'drawing') return;
  if (player.id === room.artistId) return; // художник не участвует
  const now = Date.now();
  if (now - player.lastGuessAt < GUESS_COOLDOWN) return;
  player.lastGuessAt = now;

  // Уже угадавшие общаются только между собой
  if (player.hasGuessed) {
    broadcast(room, {
      t: 'chat',
      kind: 'gallery',
      from: { id: player.id, name: player.name },
      text: String(text).slice(0, 100),
    }, (p) => p.hasGuessed && p.id !== player.id);
    return;
  }

  const guess = normalize(text);
  const target = normalize(room.word);
  const shown = String(text).slice(0, 100);

  if (guess && target && guess === target) {
    player.hasGuessed = true;
    const bonus = Math.round(10 * room.timeLeft / Math.max(1, room.settings.drawTime));
    const points = 10 + bonus;
    player.score += points;
    const artist = room.players.get(room.artistId);
    if (artist) artist.score += 5;
    broadcast(room, { t: 'guessed', id: player.id, name: player.name, points });
    sysChat(room, `${player.name} угадал слово! (+${points})`);

    const remaining = [...room.players.values()]
      .filter((p) => p.id !== room.artistId && p.online && !p.hasGuessed);
    if (remaining.length === 0) endTurn(room, 'all_guessed');
    else broadcastState(room);
    return;
  }

  // Обычная (неверная) догадка — видят все
  broadcast(room, { t: 'chat', kind: 'guess', from: { id: player.id, name: player.name }, text: shown });

  // «Почти получилось» — только самому игроку
  if (guess && target) {
    const d = levenshtein(guess, target);
    if (d > 0 && d <= Math.max(1, Math.floor(target.length / 4))) {
      sendTo(player.ws, { t: 'chat', kind: 'system', text: 'Почти получилось!' });
    }
  }
}

function removePlayer(room, id, silent) {
  const p = room.players.get(id);
  if (!p) return;
  const wasArtist = id === room.artistId;

  if (p.removeTimer) clearTimeout(p.removeTimer);
  if (p.artistTimer) clearTimeout(p.artistTimer);
  room.players.delete(id);
  room.queue = room.queue.filter((x) => x !== id);

  if (room.hostId === id) {
    const next = [...room.players.values()].find((x) => x.online) || [...room.players.values()][0];
    if (next) {
      room.hostId = next.id;
      if (!silent) sysChat(room, `Ведущий теперь ${next.name}`);
    } else {
      room.hostId = null;
    }
  }

  if (!silent) sysChat(room, `${p.name} покинул комнату`);

  if (room.players.size === 0) {
    destroyRoom(room);
    return;
  }

  if (room.phase === 'lobby' || room.phase === 'game_over') {
    broadcastState(room);
    return;
  }

  // Шёл ход
  if (wasArtist && (room.phase === 'word_choosing' || room.phase === 'drawing')) {
    endTurn(room, 'artist_left');
  } else if (room.players.size < MIN_PLAYERS) {
    gameOver(room);
  } else {
    broadcastState(room);
  }
}

function onDisconnect(room, player) {
  player.online = false;
  player.ws = null;
  sysChat(room, `${player.name} отключился`);

  if (room.phase === 'lobby' || room.phase === 'game_over') {
    removePlayer(room, player.id, false);
    return;
  }

  // Во время игры даём шанс вернуться
  broadcastState(room);
  player.removeTimer = setTimeout(() => {
    if (rooms.has(room.code) && room.players.get(player.id) && !player.online) {
      removePlayer(room, player.id, false);
    }
  }, DISCONNECT_GRACE * 1000);

  if (player.id === room.artistId && room.phase === 'drawing') {
    player.artistTimer = setTimeout(() => {
      if (rooms.has(room.code) && room.players.get(player.id) && !player.online &&
          room.phase === 'drawing' && room.artistId === player.id) {
        endTurn(room, 'artist_offline');
      }
    }, ARTIST_GRACE * 1000);
  }
}

function rejoin(room, ws, playerId) {
  const p = room.players.get(playerId);
  if (!p) return false;
  if (p.removeTimer) clearTimeout(p.removeTimer);
  if (p.artistTimer) clearTimeout(p.artistTimer);
  p.online = true;
  p.ws = ws;
  ws.playerId = p.id;
  ws.roomCode = room.code;
  sysChat(room, `${p.name} вернулся`);
  sendTo(ws, { t: 'joined', code: room.code, playerId: p.id, reconnected: true });
  sendTo(ws, personalState(room, p));
  if (room.phase === 'drawing') sendTo(ws, { t: 'canvas', strokes: room.canvas });
  broadcastState(room);
  return true;
}

// ---------- Таймер хода ----------

function tick(room) {
  room.lastActivity = Date.now();
  if (room.phase !== 'word_choosing' && room.phase !== 'drawing' && room.phase !== 'turn_end') return;
  room.timeLeft--;
  broadcast(room, { t: 'timer', phase: room.phase, timeLeft: Math.max(0, room.timeLeft) });
  if (room.timeLeft <= 0) {
    switch (room.phase) {
      case 'word_choosing': chooseWord(room, 0); break;
      case 'drawing': endTurn(room, 'timeout'); break;
      case 'turn_end': nextTurn(room); break;
      default: break;
    }
  }
}

// ---------- Обработка сообщений ----------

function sendError(ws, message) {
  sendTo(ws, { t: 'error', message });
}

function handleMsg(ws, msg) {
  const t = msg.t;

  // --- Вне комнаты ---
  if (t === 'create') {
    const room = newRoom();
    const p = addPlayer(room, ws, msg.name, msg.avatar);
    sendTo(ws, { t: 'joined', code: room.code, playerId: p.id });
    sysChat(room, `${p.name} создал комнату`);
    broadcastState(room);
    return;
  }

  if (t === 'join') {
    const code = String(msg.code || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return sendError(ws, 'Комната не найдена. Проверь код.');
    if (room.players.size >= MAX_PLAYERS) return sendError(ws, 'Комната уже заполнена (10 игроков).');
    const p = addPlayer(room, ws, msg.name, msg.avatar);
    sendTo(ws, { t: 'joined', code: room.code, playerId: p.id });
    sysChat(room, `${p.name} присоединился`);
    broadcastState(room);
    if (room.phase === 'drawing') sendTo(ws, { t: 'canvas', strokes: room.canvas });
    return;
  }

  if (t === 'rejoin') {
    const code = String(msg.code || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room || !rejoin(room, ws, String(msg.playerId || ''))) {
      return sendError(ws, 'Игра не найдена. Возможно, она уже завершилась.');
    }
    return;
  }

  // --- Внутри комнаты ---
  const room = rooms.get(ws.roomCode);
  const player = room && room.players.get(ws.playerId);
  if (!room || !player) return sendError(ws, 'Ты не в комнате.');

  const isHost = player.id === room.hostId;
  const isArtist = player.id === room.artistId;

  switch (t) {
    case 'settings': {
      if (!isHost || (room.phase !== 'lobby' && room.phase !== 'game_over')) return;
      const dt = parseInt(msg.drawTime, 10);
      const rp = parseInt(msg.roundsPerPlayer, 10);
      if (Number.isFinite(dt)) room.settings.drawTime = clamp(dt, 5, 240);
      if (Number.isFinite(rp)) room.settings.roundsPerPlayer = clamp(rp, 1, 4);
      broadcastState(room);
      return;
    }

    case 'start': {
      if (!isHost) return sendError(ws, 'Начать игру может только ведущий.');
      if (room.phase !== 'lobby' && room.phase !== 'game_over') return;
      if (!startGame(room)) sendError(ws, 'Нужно минимум двое игроков в комнате.');
      return;
    }

    case 'choose_word': {
      if (!isArtist || room.phase !== 'word_choosing') return;
      chooseWord(room, parseInt(msg.index, 10));
      return;
    }

    case 'guess': {
      const text = String(msg.text || '').slice(0, 100).trim();
      if (!text) return;
      handleGuess(room, player, text);
      return;
    }

    case 'stroke': {
      if (!isArtist || room.phase !== 'drawing') return;
      const pts = validPoints(msg.p);
      if (!pts) return;
      const c = COLOR_RE.test(msg.c) ? msg.c : '#1A1A1A';
      const s = clamp(parseInt(msg.s, 10) || 6, 1, 48);
      const id = String(msg.id || uid()).slice(0, 64);
      const entry = { id, c, s, p: pts };
      room.canvas.push(entry);
      if (room.canvas.length > MAX_CANVAS_ITEMS) room.canvas.shift();
      broadcast(room, { t: 'stroke', ...entry }, (p) => p.id !== room.artistId);
      return;
    }

    case 'undo': {
      if (!isArtist || room.phase !== 'drawing') return;
      const last = room.canvas[room.canvas.length - 1];
      if (!last) return;
      room.canvas = room.canvas.filter((x) => x.id !== last.id);
      broadcast(room, { t: 'undo', id: last.id });
      return;
    }

    case 'clear': {
      if (!isArtist || room.phase !== 'drawing') return;
      room.canvas = [];
      broadcast(room, { t: 'clear' });
      return;
    }

    case 'skip': {
      if (!isArtist || room.phase !== 'drawing') return;
      endTurn(room, 'skipped');
      return;
    }

    case 'leave': {
      removePlayer(room, player.id, false);
      ws.playerId = null;
      ws.roomCode = null;
      return;
    }

    case 'ping': {
      sendTo(ws, { t: 'pong' });
      return;
    }

    default:
      return;
  }
}

// ---------- HTTP + WebSocket ----------

// Каталог клиента: раздаётся тем же сервером, поэтому `npm start`
// поднимает и клиент, и WebSocket на одном порту.
const CLIENT_DIR = path.join(__dirname, '..', 'client');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function serveFile(res, filePath, fallbackToIndex) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      if (fallbackToIndex && filePath !== path.join(CLIENT_DIR, 'index.html')) {
        return serveFile(res, path.join(CLIENT_DIR, 'index.html'), false);
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Не найдено');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

const httpServer = http.createServer((req, res) => {
  if (req.url.split('?')[0] === '/health') {
    let players = 0;
    for (const room of rooms.values()) players += room.players.size;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, players, uptime: process.uptime() | 0 }));
    return;
  }

  // Статика клиента
  let urlPath;
  try { urlPath = decodeURIComponent((req.url || '/').split('?')[0]); } catch (e) { urlPath = '/'; }
  if (urlPath === '/' || urlPath === '') urlPath = '/index.html';
  const filePath = path.normalize(path.join(CLIENT_DIR, urlPath));
  if (filePath !== CLIENT_DIR && !filePath.startsWith(CLIENT_DIR + path.sep)) {
    res.writeHead(403);
    res.end('Запрещено');
    return;
  }
  serveFile(res, filePath, true); // неизвестные пути → index.html
});

const wss = new WebSocketServer({ server: httpServer });

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.playerId = null;
  ws.roomCode = null;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data) => {
    if (typeof data !== 'string' && data.length > 10240) return; // слишком большое сообщение
    let msg;
    try { msg = JSON.parse(data.toString('utf8')); } catch { return; }
    if (!msg || typeof msg.t !== 'string') return;
    try { handleMsg(ws, msg); } catch (e) { log('handler error:', e.message); }
  });

  ws.on('close', () => {
    const room = rooms.get(ws.roomCode);
    const player = room && room.players.get(ws.playerId);
    if (room && player && player.ws === ws) onDisconnect(room, player);
  });
});

// Пинг-понг на уровне протокола
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

// Сборка мусора по комнатам
setInterval(() => {
  const now = Date.now();
  for (const room of [...rooms.values()]) {
    const anyOnline = [...room.players.values()].some((p) => p.online);
    if (!anyOnline || room.players.size === 0) {
      if (!room.emptySince) room.emptySince = now;
      if (now - room.emptySince > EMPTY_ROOM_TTL * 1000) destroyRoom(room);
    } else {
      room.emptySince = null;
    }
    if (now - room.lastActivity > ROOM_TTL * 1000) destroyRoom(room);
  }
}, 15000);

httpServer.listen(PORT, () => {
  log(`Krokodilka server started on port ${PORT} (HTTP + WebSocket)`);
});
