/**
 * The game's own screen layer: title and quest log, talk prompt, dialogue
 * box, found-item toasts, the ending card, and touch controls on phones.
 * Plain DOM so it costs nothing on the GPU.
 */
import type { Input } from './player';

const CSS = `
.bi-hud{position:fixed;inset:0;pointer-events:none;font-family:ui-rounded,'SF Pro Rounded','Nunito','Segoe UI',system-ui,sans-serif;color:#3b2f27;z-index:5;-webkit-user-select:none;user-select:none}
.bi-card{background:rgba(255,250,240,.92);border-radius:16px;box-shadow:0 2px 10px rgba(80,50,20,.10)}
.bi-top{position:absolute;left:16px;top:16px;padding:12px 16px;max-width:300px}
.bi-title{font-weight:800;font-size:20px;letter-spacing:.2px;margin:0 0 6px}
.bi-title a{color:inherit;text-decoration:none}
.bi-back{font-size:12px;font-weight:600;color:#9b7b62;text-decoration:none;pointer-events:auto}
.bi-log{list-style:none;margin:6px 0 0;padding:0;font-size:14px;line-height:1.45}
.bi-log li{display:flex;gap:8px;align-items:baseline}
.bi-log li::before{content:'';flex:none;width:8px;height:8px;border-radius:50%;background:#e8833a;transform:translateY(-1px)}
.bi-log li.done{color:#9b8a7a;text-decoration:line-through}
.bi-log li.done::before{background:#9bd17c}
.bi-log li.sub{padding-left:16px;font-size:13px;color:#6d5a4b}
.bi-log li.sub::before{width:6px;height:6px;background:#d8c2ae}
.bi-inv{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.bi-inv span{font-size:12px;font-weight:700;padding:3px 8px;border-radius:999px;background:#f3e3c9}
.bi-prompt{position:absolute;left:50%;bottom:150px;transform:translateX(-50%);padding:8px 14px;font-weight:700;font-size:15px;display:none;align-items:center;gap:8px}
.bi-key{display:inline-grid;place-items:center;min-width:24px;height:24px;padding:0 6px;border-radius:7px;background:#3b2f27;color:#fff8ec;font-size:13px}
.bi-talk{position:absolute;left:50%;bottom:24px;transform:translateX(-50%);width:min(640px,calc(100% - 32px));padding:16px 20px 14px;display:none;pointer-events:auto;cursor:pointer}
.bi-name{display:inline-block;font-weight:800;font-size:14px;padding:2px 10px;border-radius:999px;color:#fff;margin-bottom:6px}
.bi-text{font-size:17px;line-height:1.45;min-height:50px}
.bi-next{font-size:12px;color:#9b8a7a;text-align:right;margin-top:4px}
.bi-toast{position:absolute;left:50%;top:22px;transform:translateX(-50%) translateY(-10px);padding:8px 16px;font-weight:700;opacity:0;transition:opacity .25s,transform .25s}
.bi-toast.on{opacity:1;transform:translateX(-50%) translateY(0)}
.bi-help{position:absolute;left:50%;transform:translateX(-50%);bottom:16px;text-align:center;padding:8px 12px;font-size:13px;line-height:1.6;transition:opacity .6s}
.bi-end{position:absolute;inset:0;display:none;place-items:center;pointer-events:auto;background:rgba(255,244,225,.25)}
.bi-end .bi-card{padding:24px 28px;text-align:center;max-width:360px}
.bi-end h2{margin:0 0 6px;font-size:24px}
.bi-end p{margin:0 0 14px;font-size:15px;line-height:1.5}
.bi-btn{pointer-events:auto;border:0;border-radius:999px;background:#e8833a;color:#fff;font:inherit;font-weight:800;font-size:15px;padding:10px 18px;cursor:pointer}
.bi-touch{display:none}
.bi-phone{display:none}
.bi-map{position:absolute;left:16px;bottom:16px;width:150px;height:150px;border-radius:50%;box-shadow:0 2px 10px rgba(80,50,20,.18);border:3px solid rgba(255,250,240,.95)}
@media (pointer:coarse){
 .bi-touch{display:block}
 .bi-help{display:none}
 .bi-prompt .bi-key,.bi-desk{display:none}
 .bi-phone{display:inline}
 .bi-top{left:10px;top:48px;padding:8px 12px;max-width:200px}
 .bi-title{font-size:16px;margin-bottom:2px}
 .bi-log{font-size:12px}
 .bi-log li.sub{font-size:11px}
 .bi-prompt{bottom:auto;top:40%;}
 .bi-map{width:92px;height:92px;left:auto;right:10px;top:48px;bottom:auto}
 .bi-talk{bottom:180px}
 .bi-text{font-size:15px}
}
.bi-stick{position:absolute;left:24px;bottom:28px;width:124px;height:124px;border-radius:50%;background:rgba(255,250,240,.55);pointer-events:auto;touch-action:none}
.bi-nub{position:absolute;left:50%;top:50%;width:52px;height:52px;margin:-26px 0 0 -26px;border-radius:50%;background:rgba(255,250,240,.95);box-shadow:0 2px 8px rgba(80,50,20,.2)}
.bi-btns{position:absolute;right:20px;bottom:34px;display:flex;gap:14px;align-items:flex-end}
.bi-round{pointer-events:auto;touch-action:none;width:72px;height:72px;border-radius:50%;border:0;font:inherit;font-weight:800;font-size:14px;background:rgba(255,250,240,.9);color:#3b2f27;box-shadow:0 2px 8px rgba(80,50,20,.2)}
.bi-round.talk{background:#e8833a;color:#fff;width:84px;height:84px}
.bi-round.talk.idle{opacity:.45}
`;

export interface LogLine {
  text: string;
  done?: boolean;
  sub?: boolean;
}

export class Hud {
  readonly root: HTMLDivElement;
  readonly map: HTMLCanvasElement;
  private readonly log: HTMLUListElement;
  private readonly inv: HTMLDivElement;
  private readonly promptEl: HTMLDivElement;
  private readonly talk: HTMLDivElement;
  private readonly nameEl: HTMLSpanElement;
  private readonly textEl: HTMLDivElement;
  private readonly toastEl: HTMLDivElement;
  private readonly help: HTMLDivElement;
  private readonly endEl: HTMLDivElement;
  private readonly talkBtn: HTMLButtonElement;
  private toastTimer = 0;
  private lastLog = '';
  private lastInv = '';

  constructor(input: Input) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    const root = (this.root = document.createElement('div'));
    root.className = 'bi-hud';
    root.innerHTML = `
      <div class="bi-card bi-top">
        <a class="bi-back" href="/">Frameslice demo</a>
        <h1 class="bi-title">Beacon Island</h1>
        <ul class="bi-log"></ul>
        <div class="bi-inv"></div>
      </div>
      <canvas class="bi-map" width="300" height="300"></canvas>
      <div class="bi-card bi-prompt"><span class="bi-key">E</span><span></span></div>
      <div class="bi-card bi-talk"><span class="bi-name"></span><div class="bi-text"></div><div class="bi-next"><span class="bi-desk">E or tap</span><span class="bi-phone">Tap</span> to go on</div></div>
      <div class="bi-card bi-toast"></div>
      <div class="bi-card bi-help"><b>WASD</b> or arrows to move, <b>Shift</b> to run<br><b>Space</b> to hop, <b>E</b> to talk, wheel to zoom</div>
      <div class="bi-end"><div class="bi-card"><h2>The light is back on</h2><p>Lumen's beam is turning again and the boats can find Beacon Island tonight. Thanks for playing.</p><button class="bi-btn">Keep exploring</button></div></div>
      <div class="bi-touch">
        <div class="bi-stick"><div class="bi-nub"></div></div>
        <div class="bi-btns"><button class="bi-round hop">Hop</button><button class="bi-round talk idle">Talk</button></div>
      </div>`;
    document.body.appendChild(root);
    const q = <T extends Element>(s: string) => root.querySelector(s) as T;
    this.map = q('.bi-map');
    this.log = q('.bi-log');
    this.inv = q('.bi-inv');
    this.promptEl = q('.bi-prompt');
    this.talk = q('.bi-talk');
    this.nameEl = q('.bi-name');
    this.textEl = q('.bi-text');
    this.toastEl = q('.bi-toast');
    this.help = q('.bi-help');
    this.endEl = q('.bi-end');
    this.talkBtn = q('.bi-round.talk');
    this.talk.addEventListener('pointerdown', e => {
      e.preventDefault();
      input.press('talk');
    });
    this.talkBtn.addEventListener('pointerdown', e => {
      e.preventDefault();
      input.press('talk');
    });
    q<HTMLButtonElement>('.bi-round.hop').addEventListener('pointerdown', e => {
      e.preventDefault();
      input.press('hop');
    });
    q<HTMLButtonElement>('.bi-end .bi-btn').addEventListener('click', () => (this.endEl.style.display = 'none'));
    this.stick(q('.bi-stick'), q('.bi-nub'), input);
    window.setTimeout(() => (this.help.style.opacity = '0'), 14000);
  }

  private stick(base: HTMLDivElement, nub: HTMLDivElement, input: Input): void {
    let id: number | null = null;
    const move = (e: PointerEvent) => {
      const r = base.getBoundingClientRect();
      let x = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
      let y = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
      const len = Math.hypot(x, y);
      if (len > 1) {
        x /= len;
        y /= len;
      }
      input.stick = { x, y };
      nub.style.transform = `translate(${x * 36}px, ${y * 36}px)`;
    };
    base.addEventListener('pointerdown', e => {
      id = e.pointerId;
      base.setPointerCapture(e.pointerId);
      move(e);
    });
    base.addEventListener('pointermove', e => {
      if (e.pointerId === id) move(e);
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      id = null;
      input.stick = { x: 0, y: 0 };
      nub.style.transform = '';
    };
    base.addEventListener('pointerup', end);
    base.addEventListener('pointercancel', end);
  }

  setLog(lines: LogLine[]): void {
    const key = JSON.stringify(lines);
    if (key === this.lastLog) return;
    this.lastLog = key;
    this.log.replaceChildren(
      ...lines.map(l => {
        const li = document.createElement('li');
        li.textContent = l.text;
        if (l.done) li.classList.add('done');
        if (l.sub) li.classList.add('sub');
        return li;
      }),
    );
  }

  setInventory(items: string[]): void {
    const key = items.join('|');
    if (key === this.lastInv) return;
    this.lastInv = key;
    this.inv.replaceChildren(
      ...items.map(t => {
        const s = document.createElement('span');
        s.textContent = t;
        return s;
      }),
    );
  }

  prompt(text: string | null): void {
    this.promptEl.style.display = text ? 'flex' : 'none';
    if (text) (this.promptEl.lastElementChild as HTMLElement).textContent = text;
    this.talkBtn.classList.toggle('idle', !text && this.talk.style.display !== 'block');
  }

  say(name: string, color: string, text: string): void {
    this.talk.style.display = 'block';
    this.nameEl.textContent = name;
    this.nameEl.style.background = color;
    this.textEl.textContent = text;
    this.promptEl.style.display = 'none';
    this.talkBtn.classList.remove('idle');
  }

  closeTalk(): void {
    this.talk.style.display = 'none';
  }

  toast(text: string): void {
    this.toastEl.textContent = text;
    this.toastEl.classList.add('on');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('on'), 2600);
  }

  hideHelp(): void {
    this.help.style.opacity = '0';
  }

  showEnd(): void {
    this.endEl.style.display = 'grid';
  }
}
