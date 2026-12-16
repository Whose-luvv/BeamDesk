// How the remote picture is placed in the window: fitted, stretched or zoomed.
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const EDGE = 48; // px from the border where a zoomed picture starts to scroll

export class View {
  constructor(stage, canvas, video) {
    Object.assign(this, { stage, canvas, video, mode: 'fit', scale: 1, width: 0, height: 0, dx: 0, dy: 0, onchange: () => {} });
    new ResizeObserver(() => this.layout()).observe(stage);
    video.addEventListener('resize', () => this.layout());
  }
  /** 'fit', 'width', 'stretch', or a number: 1 is one remote pixel per screen pixel. */
  set(mode) {
    // Keep the middle of the visible part in the middle.
    const { stage: s } = this;
    const cx = (s.scrollLeft + s.clientWidth / 2) / (this.width || 1); const cy = (s.scrollTop + s.clientHeight / 2) / (this.height || 1);
    this.mode = mode; this.layout();
    s.scrollLeft = cx * this.width - s.clientWidth / 2; s.scrollTop = cy * this.height - s.clientHeight / 2;
  }
  layout() {
    const vw = this.video.videoWidth || 1600; const vh = this.video.videoHeight || 900;
    const w = this.stage.clientWidth; const h = this.stage.clientHeight; const dpr = devicePixelRatio || 1;
    if (this.mode === 'stretch') { this.width = w; this.height = h; } else {
      const k = this.mode === 'fit' ? Math.min(w / vw, h / vh) : this.mode === 'width' ? w / vw : this.mode / dpr;
      this.width = vw * k; this.height = vh * k;
    }
    this.scale = (this.width / vw) * dpr;
    this.canvas.style.width = `${this.width}px`; this.canvas.style.height = `${this.height}px`;
    this.onchange();
  }
  step(direction) {
    const list = direction > 0 ? STEPS : [...STEPS].reverse();
    return list.find((s) => (direction > 0 ? s > this.scale * 1.01 : s < this.scale * 0.99)) ?? list.at(-1);
  }
  get larger() { return this.width > this.stage.clientWidth + 1 || this.height > this.stage.clientHeight + 1; }
  /** Window position to 0..1 on the remote screen. */
  point(x, y) {
    const r = this.canvas.getBoundingClientRect(); const c = (v) => Math.min(1, Math.max(0, v));
    return [c((x - r.left) / r.width), c((y - r.top) / r.height)];
  }
  /** Scrolls a zoomed picture while the pointer is near the window's border. */
  follow(x, y) {
    const r = this.stage.getBoundingClientRect();
    const push = (v, from, to) => (v < from + EDGE ? v - from - EDGE : v > to - EDGE ? v - to + EDGE : 0);
    this.dx = this.larger ? push(x, r.left, r.right) : 0; this.dy = this.larger ? push(y, r.top, r.bottom) : 0;
    if ((this.dx || this.dy) && !this.frame) {
      const run = () => {
        this.frame = null;
        if (!this.dx && !this.dy) return;
        this.stage.scrollLeft += this.dx * 0.4; this.stage.scrollTop += this.dy * 0.4;
        this.frame = requestAnimationFrame(run);
      };
      this.stage.addEventListener('pointerleave', () => { this.dx = this.dy = 0; }, { once: true });
      run();
    }
  }
  /** Brings a point of the remote screen into view. */
  reveal(px, py) {
    const s = this.stage; const x = px * this.width; const y = py * this.height; const m = 60;
    s.scrollLeft = Math.min(Math.max(s.scrollLeft, x - s.clientWidth + m), x - m); s.scrollTop = Math.min(Math.max(s.scrollTop, y - s.clientHeight + m), y - m);
  }
}
