/**
 * The scene change between the island and the Tanglewood, the way old
 * handheld games did it: a dark circle closes on Pip, the next area loads
 * behind it, and the circle opens again. Plain DOM over the canvas.
 *
 * The loading itself is not done here. While the screen is dark, the
 * scheduler's "tiles", "props" and "grass" jobs build the new area, and
 * this waits until they report it ready.
 */

const CSS = `
.bi-iris{position:fixed;inset:0;pointer-events:none;z-index:6;overflow:hidden;display:none}
.bi-iris-hole{position:absolute;border-radius:50%;box-shadow:0 0 0 300vmax #231a14;transform:translate(-50%,-50%)}
.bi-iris-label{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);color:#fff4e2;font-family:ui-rounded,'SF Pro Rounded','Nunito','Segoe UI',system-ui,sans-serif;text-align:center;opacity:0;transition:opacity .25s}
.bi-iris-label b{display:block;font-size:26px;font-weight:800;letter-spacing:.5px}
.bi-iris-label span{display:block;margin-top:8px;font-size:13px;color:#d8c2ae}
.bi-iris-bar{width:160px;height:6px;border-radius:3px;background:rgba(255,244,226,.18);margin:12px auto 0;overflow:hidden}
.bi-iris-bar i{display:block;height:100%;width:0;background:#e8833a;border-radius:3px}
`;

export type Area = 'island' | 'forest' | 'pass';

const TITLE: Record<Area, [string, string]> = {
  island: ['Beacon Island', 'Back to the sea air'],
  forest: ['Tanglewood', 'Watch out for the Clinkers'],
  pass: ['Ember Pass', 'Drive to the old depot. Mind the cannon shots'],
};

const CLOSE = 0.65;
const OPEN = 0.75;
const MIN_DARK = 0.45;

export class Warp {
  private readonly el: HTMLDivElement;
  private readonly hole: HTMLDivElement;
  private readonly label: HTMLDivElement;
  private readonly title: HTMLElement;
  private readonly note: HTMLElement;
  private readonly bar: HTMLElement;
  state: 'idle' | 'closing' | 'loading' | 'opening' = 'idle';
  private t = 0;
  to: Area = 'forest';
  /** Called once the screen is fully dark: switch areas and move Pip. */
  onSwitch: ((to: Area) => void) | null = null;
  /** While dark: how much of the new area is ready, 0..1. */
  progress: () => number = () => 1;
  /** Where Pip is on screen (pixels), so the circle closes on Pip. */
  cx = innerWidth / 2;
  cy = innerHeight / 2;

  constructor() {
    if (!document.getElementById('bi-iris-css')) {
      const st = document.createElement('style');
      st.id = 'bi-iris-css';
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    this.el = document.createElement('div');
    this.el.className = 'bi-iris';
    this.hole = document.createElement('div');
    this.hole.className = 'bi-iris-hole';
    this.label = document.createElement('div');
    this.label.className = 'bi-iris-label';
    this.label.innerHTML = '<b></b><span></span><div class="bi-iris-bar"><i></i></div>';
    this.title = this.label.querySelector('b')!;
    this.note = this.label.querySelector('span')!;
    this.bar = this.label.querySelector('i')!;
    this.el.append(this.hole, this.label);
    document.body.appendChild(this.el);
  }

  get busy(): boolean {
    return this.state !== 'idle';
  }

  start(to: Area): void {
    if (this.busy) return;
    this.to = to;
    this.state = 'closing';
    this.t = 0;
    [this.title.textContent, this.note.textContent] = TITLE[to];
    this.el.style.display = 'block';
    this.set(1);
  }

  /** Every frame, from the mandatory "player" job. */
  update(dt: number): void {
    if (this.state === 'idle') return;
    this.t += dt;
    if (this.state === 'closing') {
      const k = Math.min(1, this.t / CLOSE);
      this.set(1 - ease(k));
      if (k >= 1) {
        this.state = 'loading';
        this.t = 0;
        this.cx = innerWidth / 2;
        this.cy = innerHeight / 2;
        this.label.style.opacity = '1';
        this.onSwitch?.(this.to);
      }
    } else if (this.state === 'loading') {
      const p = Math.max(0, Math.min(1, this.progress()));
      this.bar.style.width = `${Math.round(p * 100)}%`;
      if (p >= 1 && this.t >= MIN_DARK) {
        this.state = 'opening';
        this.t = 0;
        this.label.style.opacity = '0';
      }
    } else {
      const k = Math.min(1, this.t / OPEN);
      this.set(ease(k));
      if (k >= 1) {
        this.state = 'idle';
        this.el.style.display = 'none';
      }
    }
  }

  /** 1 = fully open, 0 = closed. */
  private set(open: number): void {
    const r = open * Math.hypot(innerWidth, innerHeight) * 1.05;
    this.hole.style.width = this.hole.style.height = `${2 * r}px`;
    this.hole.style.left = `${this.cx}px`;
    this.hole.style.top = `${this.cy}px`;
  }
}

function ease(k: number): number {
  return k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
}
