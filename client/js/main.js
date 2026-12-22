/**
 * «Крокодилка» — точка входа клиента.
 * Экраны: главная → лобби → игра. Общение с сервером — через WebSocket.
 */

import { WS_URL, saveServerUrl } from './config.js';
import { vkInit, vkProfile, vkShare, isVk } from './vk.js';
import { Net } from './net.js';
import { Board, PALETTE, SIZES } from './board.js';
import * as ui from './ui.js';

const { $ } = ui;

const net = new Net(WS_URL);

let session = null;       // { code, playerId }
let state = null;          // последнее состояние комнаты
let inGame = false;        // находимся ли на игровом экране
let myName = '';
let myAvatar = '';
let overlayKind = null;    // какой оверлей открыт сейчас
let reconnectDelay = 1000;
let reconnectTimer = null;
let scoresStrip = null;

const board = new Board($('#board'), {
  onStroke: (e) => net.send({ t: 'stroke', id: e.id, c: e.c, s: e.s, p: e.p }),
  canDraw: () => !!(state && state.phase === 'drawing' && session && state.artistId === session.playerId),
});

// ---------- Запуск ----------

async function boot() {
  bindUi();
  buildToolbar();
  bindNet();

  await vkInit();
  const prof = await vkProfile();
  if (prof && prof.name) {
    myName = prof.name;
    myAvatar = prof.avatar || '';
    $('#name-input').value = myName;
    localStorage.setItem('krok_name', myName);
    localStorage.setItem('krok_avatar', myAvatar);
  } else {
    $('#name-input').value = localStorage.getItem('krok_name') || '';
  }
  if (myAvatar) {
    const av = $('#avatar');
    av.src = myAvatar;
    av.classList.remove('hidden');
  }

  // Автовозврат в игру после перезагрузки страницы
  const saved = readSession();
  if (saved) {
    session = saved;
    ui.showReconnect();
    try {
      await net.connect();
      net.send({ t: 'rejoin', code: session.code, playerId: session.playerId });
    } catch (e) {
      scheduleReconnect();
    }
  }
}

// ---------- Привязка UI ----------

function bindUi() {
  const codeInput = $('#code-input');

  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 4);
  });
  codeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') enterRoom('join');
  });

  $('#btn-create').addEventListener('click', () => enterRoom('create'));
  $('#btn-join').addEventListener('click', () => enterRoom('join'));

  $('#btn-server').addEventListener('click', () => {
    const cur = localStorage.getItem('krok_server') || WS_URL;
    const v = prompt('Адрес игрового сервера (WebSocket),\nнапример: wss://krokodilka.example.com', cur);
    if (v != null && v.trim()) {
      saveServerUrl(v.trim());
      location.reload();
    }
  });

  $('#btn-leave-lobby').addEventListener('click', leaveRoom);

  $('#room-code').addEventListener('click', async () => {
    if (!state) return;
    try {
      await navigator.clipboard.writeText(state.code);
      ui.toast(`Код ${state.code} скопирован`);
    } catch (e) {
      ui.toast(`Код комнаты: ${state.code}`);
    }
  });

  $('#set-time').addEventListener('change', sendSettings);
  $('#set-rounds').addEventListener('change', sendSettings);
  $('#btn-start').addEventListener('click', () => net.send({ t: 'start' }));

  $('#chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#chat-input');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    net.send({ t: 'guess', text });
  });

  $('#tool-eraser').addEventListener('click', toggleEraser);
  $('#btn-undo').addEventListener('click', () => net.send({ t: 'undo' }));
  $('#btn-clear').addEventListener('click', () => net.send({ t: 'clear' }));
  $('#btn-skip').addEventListener('click', () => {
    net.send({ t: 'skip' });
    ui.toast('Слово пропущено');
  });
}

function sendSettings() {
  net.send({
    t: 'settings',
    drawTime: parseInt($('#set-time').value, 10),
    roundsPerPlayer: parseInt($('#set-rounds').value, 10),
  });
}

// ---------- Панель инструментов художника ----------

function buildToolbar() {
  const colors = $('#colors');
  PALETTE.forEach((c, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch' + (i === 0 ? ' selected' : '');
    b.style.background = c;
    b.title = c;
    b.addEventListener('click', () => selectColor(i));
    colors.append(b);
  });

  const sizes = $('#sizes');
  SIZES.forEach((s, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'size-btn' + (i === 1 ? ' selected' : '');
    b.title = `${s.value}`;
    const dot = document.createElement('span');
    dot.className = 'size-dot';
    const d = Math.max(4, Math.round(s.value * 0.8));
    dot.style.width = `${d}px`;
    dot.style.height = `${d}px`;
    b.append(dot);
    b.addEventListener('click', () => selectSize(i));
    sizes.append(b);
  });
}

function selectColor(i) {
  board.setColor(PALETTE[i]);
  ui.$$('.swatch').forEach((b, j) => b.classList.toggle('selected', j === i));
  $('#tool-eraser').classList.remove('selected');
}

function selectSize(i) {
  board.setSize(SIZES[i].value);
  ui.$$('.size-btn').forEach((b, j) => b.classList.toggle('selected', j === i));
}

function toggleEraser() {
  const on = !board.erase;
  board.setErase(on);
  $('#tool-eraser').classList.toggle('selected', on);
  ui.$$('.swatch').forEach((b) => b.classList.remove('selected'));
}

// ---------- Вход в комнату / выход ----------

async function enterRoom(kind) {
  myName = $('#name-input').value.trim();
  myAvatar = localStorage.getItem('krok_avatar') || myAvatar || '';
  if (!myName) {
    ui.toast('Сначала введи своё имя');
    $('#name-input').focus();
    return;
  }
  localStorage.setItem('krok_name', myName);

  const code = $('#code-input').value.trim();
  if (kind === 'join' && code.length !== 4) {
    ui.toast('Введи 4-символьный код комнаты');
    $('#code-input').focus();
    return;
  }

  try {
    await net.connect();
  } catch (e) {
    ui.toast('Не удалось подключиться к серверу. Проверь «Адрес сервера».');
    return;
  }

  if (kind === 'create') net.send({ t: 'create', name: myName, avatar: myAvatar });
  else net.send({ t: 'join', code, name: myName, avatar: myAvatar });
}

function leaveRoom() {
  net.send({ t: 'leave' });
  resetSession();
  state = null;
  inGame = false;
  ui.hideOverlay();
  overlayKind = null;
  ui.showScreen('screen-main');
}

function storeSession() {
  try { sessionStorage.setItem('krok_session', JSON.stringify(session)); } catch (e) { /* пусто */ }
}
function resetSession() {
  session = null;
  try { sessionStorage.removeItem('krok_session'); } catch (e) { /* пусто */ }
}
function readSession() {
  try { return JSON.parse(sessionStorage.getItem('krok_session')); } catch (e) { return null; }
}

// ---------- Обработка сообщений сервера ----------

function bindNet() {
  net.on('joined', (m) => {
    session = { code: m.code, playerId: m.playerId };
    storeSession();
    ui.hideReconnect();
    if (!m.reconnected) {
      inGame = false;
      ui.clearChat();
      board.reset();
      ui.showScreen('screen-lobby');
    }
  });

  net.on('state', renderState);

  net.on('word_options', (m) => {
    const box = ui.wordOptionsOverlay({
      options: m.options,
      timeLeft: m.timeLeft,
      onPick: (i) => net.send({ t: 'choose_word', index: i }),
    });
    overlayKind = 'word-options';
    ui.showOverlay(box);
  });

  net.on('canvas', (m) => board.applyCanvas(m.strokes));
  net.on('stroke', (m) => board.applyRemote(m));
  net.on('undo', (m) => board.applyUndo(m.id));
  net.on('clear', () => board.applyClear());

  net.on('timer', (m) => {
    if (state) {
      state.timeLeft = m.timeLeft;
      state.phase = m.phase;
    }
    renderTimer(m.timeLeft, m.phase);
  });

  net.on('chat', (m) => ui.addChat(m, session && session.playerId));

  net.on('guessed', (m) => ui.toast(`${m.name} угадал слово!`));

  net.on('turn_end', (m) => {
    overlayKind = 'turn-end';
    ui.showOverlay(ui.turnEndOverlay(m));
  });

  net.on('game_over', (m) => {
    const box = ui.gameOverOverlay({
      results: m.results,
      meId: session && session.playerId,
      isHost: !!(state && session && state.hostId === session.playerId),
      canShare: isVk(),
      onAgain: () => net.send({ t: 'start' }),
      onShare: async () => {
        const me = m.results.find((r) => r.id === (session && session.playerId));
        const text = `Играю в «Крокодилку» — нарисуй и угадай! ${me ? `Мой результат: ${me.score} баллов, ${me.place}-е место. ` : ''}Заходи в группу и присоединяйся!`;
        const ok = await vkShare(text);
        if (!ok) ui.toast('Поделиться можно только из VK');
      },
      onExit: () => {
        ui.hideOverlay();
        overlayKind = null;
        inGame = false;
        ui.showScreen('screen-lobby');
        if (state) renderLobby(state);
      },
    });
    overlayKind = 'game-over';
    ui.showOverlay(box);
  });

  net.on('error', (m) => {
    ui.toast(m.message);
    if (session && /не найдена|завершилась/i.test(m.message)) {
      resetSession();
      state = null;
      inGame = false;
      ui.hideReconnect();
      ui.hideOverlay();
      overlayKind = null;
      ui.showScreen('screen-main');
    }
  });

  net.on('_close', ({ byUs }) => {
    if (byUs || !session) return;
    ui.showReconnect();
    scheduleReconnect();
  });
}

// ---------- Переподключение ----------

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(async () => {
    if (!session) return;
    try {
      await net.connect();
      reconnectDelay = 1000;
      net.send({ t: 'rejoin', code: session.code, playerId: session.playerId });
    } catch (e) {
      reconnectDelay = Math.min(reconnectDelay * 2, 15000);
      scheduleReconnect();
    }
  }, reconnectDelay);
}

// ---------- Рендер состояния ----------

function renderState(st) {
  state = st;
  const me = st.players.find((p) => p.id === st.you) || null;

  // Закрываем оверлеи, чей этап закончился
  if (overlayKind === 'word-options' && st.phase !== 'word_choosing') { ui.hideOverlay(); overlayKind = null; }
  if (overlayKind === 'turn-end' && st.phase !== 'turn_end') { ui.hideOverlay(); overlayKind = null; }
  if (overlayKind === 'game-over' && st.phase !== 'game_over') { ui.hideOverlay(); overlayKind = null; }

  if (st.phase === 'lobby' || (st.phase === 'game_over' && !inGame)) {
    inGame = false;
    ui.showScreen('screen-lobby');
    renderLobby(st);
    return;
  }

  if (!inGame) {
    inGame = true;
    ui.showScreen('screen-game');
  }
  renderGameHeader(st, me);
  renderPanels(st, me);
  renderScores(st);
}

function renderLobby(st) {
  $('#room-code').textContent = st.code;
  $('#players-count').textContent = `(${st.players.length}/${st.maxPlayers})`;
  ui.renderPlayerList($('#lobby-players'), st.players, st.you, st.hostId);

  const isHost = st.you === st.hostId;
  $('#lobby-settings').classList.toggle('hidden', !isHost);
  $('#btn-start').classList.toggle('hidden', !isHost);
  $('#lobby-wait').classList.toggle('hidden', isHost);
  $('#lobby-hint-min').classList.toggle('hidden', st.players.length >= st.minPlayers);

  if (isHost) {
    $('#set-time').value = String(st.settings.drawTime);
    $('#set-rounds').value = String(st.settings.roundsPerPlayer);
  }
}

function renderGameHeader(st, me) {
  $('#turn-info').textContent = `Ход ${st.turn.no}/${st.turn.total}`;

  const artist = st.players.find((p) => p.id === st.artistId);
  const artistLine = $('#artist-line');
  artistLine.textContent = 'Рисует: ';
  artistLine.append(ui.el('b', null, artist ? artist.name : '…'));

  const wl = $('#word-line');
  wl.classList.remove('revealed');

  if (st.phase === 'word_choosing') {
    wl.textContent = me && me.artist ? 'Выбери слово…' : 'Слово загадывается…';
    $('#word-hint').textContent = '';
  } else if (st.phase === 'drawing') {
    if (st.word) {
      wl.textContent = st.word.toUpperCase();
      if (me && me.hasGuessed) wl.classList.add('revealed');
    } else {
      wl.textContent = st.masked || '• • •';
    }
    $('#word-hint').textContent = st.category ? `Категория: ${st.category}` : '';
  } else {
    wl.textContent = st.word ? st.word.toUpperCase() : '';
    wl.classList.add('revealed');
    $('#word-hint').textContent = '';
  }

  renderTimer(st.timeLeft, st.phase);
}

function renderTimer(timeLeft, phase) {
  const node = $('#timer');
  node.textContent = Math.max(0, timeLeft);
  node.classList.toggle('warn', phase === 'drawing' && timeLeft <= 10);
}

function renderPanels(st, me) {
  const isArtist = !!(me && me.artist);
  const drawing = st.phase === 'drawing';

  $('#panel-artist').classList.toggle('hidden', !(isArtist && drawing));
  $('#panel-guesser').classList.toggle('hidden', isArtist && drawing);
  $('#guessed-note').classList.toggle('hidden', !(me && me.hasGuessed && !isArtist));

  const input = $('#chat-input');
  input.disabled = isArtist;
  input.placeholder = isArtist
    ? 'Художник не пишет в чат'
    : (me && me.hasGuessed ? 'Шёпот для угадавших…' : 'Что здесь нарисовано?');

  board.setEnabled(isArtist && drawing);
}

function renderScores(st) {
  if (!scoresStrip) {
    scoresStrip = ui.el('div', 'scores-strip');
    $('#word-hint').after(scoresStrip);
  }
  scoresStrip.replaceChildren();
  const sorted = [...st.players].sort((a, b) => b.score - a.score);
  for (const p of sorted) {
    const chip = ui.el('span', 'score-chip' + (p.id === st.you ? ' me' : ''));
    chip.textContent = `${p.name} ${p.score}`;
    if (p.id === st.artistId) chip.classList.add('artist');
    scoresStrip.append(chip);
  }
}

boot();
