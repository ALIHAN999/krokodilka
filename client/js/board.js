/**
 * Холст «Крокодилки»: рисование художником и приём чужих штрихов.
 *
 * Все координаты хранятся в логической системе 1000×750 (пропорция 4:3),
 * поэтому рисунок одинаково выглядит на любом устройстве.
 */

const LW = 1000;
const LH = 750;
const BG = '#FFFFFF';

export const PALETTE = [
  '#1A1A1A', // чёрный
  '#FFFFFF', // белый
  '#E63946', // красный
  '#F77F00', // оранжевый
  '#FCBF49', // жёлтый
  '#2A9D8F', // бирюзовый
  '#2D6A4F', // зелёный
  '#2688EB', // синий
  '#3D5A80', // тёмно-синий
  '#9D4EDB', // фиолетовый
  '#D6336C', // розовый
  '#8D6E63', // коричневый
];

export const SIZES = [
  { label: 4, value: 4 },
  { label: 10, value: 10 },
  { label: 18, value: 18 },
  { label: 30, value: 30 },
];

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `s${Date.now()}${Math.random()}`);

export class Board {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {Object} opts { onStroke(entry), canDraw() -> bool }
   */
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onStroke = opts.onStroke || (() => {});
    this.canDraw = opts.canDraw || (() => true);

    this.strokes = [];      // локальная копия: [{id,c,s,p}]
    this.enabled = false;  // рисовать может только художник
    this.color = PALETTE[0];
    this.size = SIZES[1].value;
    this.erase = false;

    this.drawing = false;
    this.curId = null;
    this.curColor = null;
    this.curSize = null;
    this.buffer = [];      // точки текущего штриха, ждущие отправки
    this.lastSentPoint = null;

    this._resize();
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this._resize());
      this.ro.observe(canvas);
    } else {
      window.addEventListener('resize', () => this._resize());
    }

    canvas.addEventListener('pointerdown', (e) => this._down(e));
    canvas.addEventListener('pointermove', (e) => this._move(e));
    canvas.addEventListener('pointerup', (e) => this._up(e));
    canvas.addEventListener('pointercancel', (e) => this._up(e));
    canvas.addEventListener('pointerleave', (e) => { if (this.drawing) this._up(e); });
  }

  // ---------- Масштаб ----------

  _resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.redraw();
  }

  _scale() { return this.canvas.width / LW; }

  _toLogical(e) {
    const rect = this.canvas.getBoundingClientRect();
    return [
      Math.round(((e.clientX - rect.left) / rect.width) * LW),
      Math.round(((e.clientY - rect.top) / rect.height) * LH),
    ];
  }

  // ---------- Рисование художником ----------

  _down(e) {
    if (!this.enabled || !this.canDraw()) return;
    e.preventDefault();
    try { this.canvas.setPointerCapture(e.pointerId); } catch (err) { /* пусто */ }
    this.drawing = true;
    this.curId = uid();
    this.curColor = this.erase ? BG : this.color;
    this.curSize = this.erase ? Math.max(this.size * 2.2, 14) : this.size;
    const pt = this._toLogical(e);
    this.buffer = [pt];
    this.lastSentPoint = pt;

    const entry = { id: this.curId, c: this.curColor, s: this.curSize, p: [pt] };
    this.strokes.push(entry);
    this._dot(entry);
  }

  _move(e) {
    if (!this.drawing) return;
    e.preventDefault();
    const pt = this._toLogical(e);
    const last = this.buffer[this.buffer.length - 1];
    if (last && last[0] === pt[0] && last[1] === pt[1]) return;
    this.buffer.push(pt);
    this._line(last, pt, this.curColor, this.curSize);
    if (this.buffer.length >= 32) this._flush();
  }

  _up() {
    if (!this.drawing) return;
    this.drawing = false;
    this._flush();
  }

  _flush() {
    if (!this.buffer.length) return;
    // Первая точка батча — последняя точка предыдущего батча, чтобы линия была непрерывной
    const points = this.lastSentPoint && this.buffer[0] !== this.lastSentPoint
      ? [this.lastSentPoint, ...this.buffer]
      : [...this.buffer];
    const entry = { id: this.curId, c: this.curColor, s: this.curSize, p: points };
    this.onStroke(entry);
    this.lastSentPoint = this.buffer[this.buffer.length - 1];
    this.buffer = [];
  }

  // ---------- Примитивы ----------

  _setStyle(color, size) {
    const k = this._scale();
    this.ctx.strokeStyle = color;
    this.ctx.fillStyle = color;
    this.ctx.lineWidth = Math.max(0.5, size * k);
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
  }

  _dot(entry) {
    const k = this._scale();
    this._setStyle(entry.c, entry.s);
    const [x, y] = entry.p[0];
    this.ctx.beginPath();
    this.ctx.arc(x * k, y * k, Math.max(0.5, entry.s * k / 2), 0, Math.PI * 2);
    this.ctx.fill();
  }

  _line(a, b, color, size) {
    const k = this._scale();
    this._setStyle(color, size);
    this.ctx.beginPath();
    this.ctx.moveTo(a[0] * k, a[1] * k);
    this.ctx.lineTo(b[0] * k, b[1] * k);
    this.ctx.stroke();
  }

  _polyline(entry) {
    if (!entry.p || !entry.p.length) return;
    if (entry.p.length === 1) return this._dot(entry);
    const k = this._scale();
    this._setStyle(entry.c, entry.s);
    this.ctx.beginPath();
    this.ctx.moveTo(entry.p[0][0] * k, entry.p[0][1] * k);
    for (let i = 1; i < entry.p.length; i++) {
      this.ctx.lineTo(entry.p[i][0] * k, entry.p[i][1] * k);
    }
    this.ctx.stroke();
  }

  redraw() {
    this.ctx.fillStyle = BG;
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    for (const entry of this.strokes) this._polyline(entry);
  }

  // ---------- Приём данных с сервера ----------

  applyCanvas(strokes) {
    this.strokes = strokes || [];
    this.redraw();
  }

  applyRemote(entry) {
    this.strokes.push(entry);
    this._polyline(entry);
  }

  applyUndo(id) {
    this.strokes = this.strokes.filter((s) => s.id !== id);
    this.redraw();
  }

  applyClear() {
    this.strokes = [];
    this.redraw();
  }

  /** Новый ход — холст пуст. */
  reset() {
    this.strokes = [];
    this.redraw();
  }

  // ---------- Настройки художника ----------

  setEnabled(v) {
    this.enabled = !!v;
    if (!v) { this.drawing = false; this.buffer = []; }
    this.canvas.style.cursor = v ? 'crosshair' : 'default';
  }

  setColor(c) { this.color = c; this.erase = false; }
  setSize(s) { this.size = s; }
  setErase(v) { this.erase = !!v; }
}
