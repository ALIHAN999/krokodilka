/**
 * UI-помощники: экраны, тосты, оверлеи, чат, списки игроков.
 */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

export function showScreen(id) {
  $$('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
}

let toastTimer = null;
export function toast(text) {
  const node = $('#toast');
  node.textContent = text;
  node.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add('hidden'), 2800);
}

export function showOverlay(contentEl) {
  const card = $('#overlay-card');
  card.replaceChildren(contentEl);
  $('#overlay').classList.remove('hidden');
}

export function hideOverlay() {
  $('#overlay').classList.add('hidden');
}

export function showReconnect() { $('#reconnect').classList.remove('hidden'); }
export function hideReconnect() { $('#reconnect').classList.add('hidden'); }

/** Аватар: картинка или круг с первой буквой имени. */
export function avatarEl(avatar, name) {
  if (avatar) {
    const img = el('img', 'pl-ava');
    img.src = avatar;
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.onerror = () => img.replaceWith(avatarEl('', name));
    return img;
  }
  const fb = el('div', 'pl-ava-fb');
  fb.textContent = (name || '?').trim().charAt(0).toUpperCase();
  return fb;
}

/** Список игроков в лобби. */
export function renderPlayerList(ul, players, meId, hostId) {
  ul.replaceChildren();
  for (const p of players) {
    const li = el('li', 'pl');
    li.append(avatarEl(p.avatar, p.name));
    const name = el('span', 'pl-name', p.name + (p.id === meId ? ' (ты)' : ''));
    li.append(name);

    const badges = el('div', 'pl-badges');
    if (p.id === hostId) badges.append(el('span', 'badge host', 'ведущий'));
    if (!p.online) badges.append(el('span', 'badge offline', 'офлайн'));
    li.append(badges);
    ul.append(li);
  }
}

// ---------- Чат ----------

export function clearChat() { $('#chat').replaceChildren(); }

export function addChat(msg, meId) {
  const list = $('#chat');
  const li = el('li');
  if (msg.kind === 'system') {
    li.className = 'm-sys';
    li.textContent = msg.text;
  } else if (msg.kind === 'gallery') {
    li.className = 'm-gallery';
    li.append(el('span', 'm-name', `${msg.from.name} (шёпот)`), ` ${msg.text}`);
  } else {
    li.className = msg.from && msg.from.id === meId ? 'm-me' : '';
    li.append(el('span', 'm-name', msg.from ? msg.from.name : ''), ` ${msg.text}`);
  }
  list.append(li);
  while (list.children.length > 200) list.firstChild.remove();
  list.scrollTop = list.scrollHeight;
}

// ---------- Оверлей: выбор слова ----------

const DIFF_LABEL = { 1: 'лёгкое', 2: 'среднее', 3: 'сложное' };

export function wordOptionsOverlay({ options, timeLeft, onPick }) {
  const box = el('div');
  box.append(el('h3', 'ov-title', 'Загадай слово'));
  box.append(el('p', 'ov-sub', `Выбери одно из трёх. Осталось ${timeLeft} c — иначе выберется первое.`));
  const list = el('div', 'word-options');
  options.forEach((opt, i) => {
    const btn = el('button', 'wo-btn');
    btn.type = 'button';
    const diff = el('span', `wo-diff d${opt.difficulty}`, DIFF_LABEL[opt.difficulty] || '');
    const word = el('span', 'wo-word', opt.word);
    const meta = el('span', 'wo-meta');
    meta.append(el('span', null, opt.category));
    btn.append(diff, word, meta);
    btn.addEventListener('click', () => onPick(i));
    list.append(btn);
  });
  box.append(list);
  return box;
}

// ---------- Оверлей: итоги хода ----------

const REASONS = {
  timeout: 'Время вышло',
  all_guessed: 'Все угадали слово!',
  skipped: 'Художник пропустил слово',
  artist_left: 'Художник покинул игру',
  artist_offline: 'Художник отключился',
};

export function turnEndOverlay({ word, category, reason, guessed }) {
  const box = el('div');
  box.append(el('h3', 'ov-title', 'Ход завершён'));
  box.append(el('p', 'ov-sub', REASONS[reason] || ''));
  box.append(el('div', 'ov-word', word || '—'));
  if (category) box.append(el('div', 'ov-cat', `Категория: ${category}`));

  const list = el('ul', 'guessed-list');
  if (guessed && guessed.length) {
    for (const g of guessed) {
      const li = el('li');
      li.append(el('span', null, g.name));
      li.append(el('span', 'pts', `+баллы: ${g.score}`));
      list.append(li);
    }
  } else {
    const li = el('li');
    li.append(el('span', 'muted', 'Никто не угадал'));
    li.append(el('span', 'pts', '+0'));
    list.append(li);
  }
  box.append(list);
  box.append(el('p', 'ov-sub', 'Следующий ход начнётся автоматически…'));
  return box;
}

// ---------- Оверлей: итоги игры ----------

export function gameOverOverlay({ results, meId, isHost, onAgain, onShare, canShare, onExit }) {
  const me = results.find((r) => r.id === meId);
  const box = el('div');

  box.append(el('h3', 'ov-title', 'Игра окончена'));
  const placeWord = me ? ['Победа!', 'Второе место', 'Третье место', 'Хороший бой'][me.place - 1] || 'Спасибо за игру' : '';
  box.append(el('p', 'ov-sub', me ? `${placeWord} У тебя ${me.score} баллов.` : ''));

  const list = el('ul', 'results-list');
  for (const r of results) {
    const li = el('li');
    li.className = r.id === meId ? 'm-me' : '';
    const place = el('span', `place place-${Math.min(r.place, 3)}`, String(r.place));
    const name = el('span', 'r-name', r.name);
    const score = el('span', 'r-score', `${r.score}`);
    li.append(avatarEl(r.avatar, r.name), place, name, score);
    list.append(li);
  }
  box.append(list);

  const actions = el('div', 'ov-actions');
  if (isHost) {
    const again = el('button', 'btn btn-primary', 'Играть снова');
    again.type = 'button';
    again.addEventListener('click', onAgain);
    actions.append(again);
  } else {
    actions.append(el('p', 'muted small', 'Ведущий может запустить игру заново.'));
  }
  if (canShare) {
    const share = el('button', 'btn btn-secondary', 'Поделиться результатом в VK');
    share.type = 'button';
    share.addEventListener('click', onShare);
    actions.append(share);
  }
  const exit = el('button', 'btn btn-secondary', 'Выйти в лобби');
  exit.type = 'button';
  exit.addEventListener('click', onExit);
  actions.append(exit);
  box.append(actions);
  return box;
}
