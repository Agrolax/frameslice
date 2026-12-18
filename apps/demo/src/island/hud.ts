/**
 * The game's own screen layer: title and quest log, talk prompt, dialogue
 * box, found-item toasts, the ending card, and touch controls on phones.
 * Plain DOM so it costs nothing on the GPU.
 */
import type { Input } from './player';

const CSS = `
.bi-hud{position:fixed;inset:0;pointer-events:none;font-family:ui-rounded,'SF Pro Rounded','Nunito','Segoe UI',system-ui,sans-serif;color:#3b2f27;z-index:5;-webkit-user-select:none;user-select:none}
.bi-card{background:rgba(255,250,240,.92);border-radius:16px;box-shadow:0 2px 10px rgba(80,50,20,.10)}
.bi-tl{position:absolute;left:16px;top:16px;display:flex;flex-direction:column;align-items:flex-start;gap:8px;max-width:300px}
.bi-top{position:relative;padding:8px 46px 8px 10px;width:300px;box-sizing:border-box;pointer-events:auto}
.bi-head{display:flex;align-items:center;gap:8px;width:100%;border:0;background:none;padding:2px 0;font:inherit;color:inherit;text-align:left;cursor:pointer;min-height:30px}
.bi-chev{flex:none;width:18px;height:18px;border-radius:50%;background:#f3e3c9;display:grid;place-items:center;transition:transform .2s}
.bi-chev::before{content:'';width:5px;height:5px;border-right:2px solid #5a4636;border-bottom:2px solid #5a4636;transform:translateY(-1px) rotate(45deg)}
.bi-top:not(.closed) .bi-chev{transform:rotate(180deg)}
.bi-headtext{display:flex;flex-direction:column;min-width:0}
.bi-title{font-weight:800;font-size:17px;letter-spacing:.2px;line-height:1.2}
.bi-now{font-size:13px;color:#6d5a4b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.3}
.bi-top:not(.closed) .bi-now{display:none}
.bi-top.closed .bi-body{display:none}
.bi-top.fresh{animation:bi-pop .5s}
@keyframes bi-pop{40%{transform:scale(1.04)}}
.bi-body{padding:2px 0 4px 26px}
.bi-mute{position:absolute;right:8px;top:8px;width:30px;height:30px;border:0;border-radius:50%;background:#f3e3c9;color:#5a4636;display:grid;place-items:center;cursor:pointer;pointer-events:auto;padding:0}
.bi-mute svg{width:17px;height:17px}
.bi-mute .off{display:none}.bi-mute.muted .on{display:none}.bi-mute.muted .off{display:block}
.bi-back{display:inline-block;margin-top:8px;font-size:12px;font-weight:600;color:#9b7b62;text-decoration:none;pointer-events:auto}
.bi-log{list-style:none;margin:4px 0 0;padding:0;font-size:14px;line-height:1.45}
.bi-log li{display:flex;gap:8px;align-items:baseline}
.bi-log li::before{content:'';flex:none;width:8px;height:8px;border-radius:50%;background:#e8833a;transform:translateY(-1px)}
.bi-log li.done{color:#9b8a7a;text-decoration:line-through}
.bi-log li.done::before{background:#9bd17c}
.bi-log li.sub{padding-left:16px;font-size:13px;color:#6d5a4b}
.bi-log li.sub::before{width:6px;height:6px;background:#d8c2ae}
.bi-hearts{display:none;gap:3px;padding:5px 8px;border-radius:999px;background:rgba(255,250,240,.75)}
.bi-hearts svg{width:22px;height:20px;transition:transform .2s}
.bi-hearts svg.lost{opacity:.28;transform:scale(.8)}
.bi-hearts.hurt{animation:bi-shake .35s}
@keyframes bi-shake{25%{transform:translateX(-4px)}75%{transform:translateX(4px)}}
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
 .bi-tl{left:10px;top:48px;gap:6px;max-width:calc(100vw - 124px)}
 .bi-top{width:auto;max-width:calc(100vw - 124px);padding:6px 40px 6px 8px;border-radius:14px}
 .bi-top.closed{width:auto}
 .bi-top:not(.closed){width:min(280px,calc(100vw - 124px))}
 .bi-head{min-height:26px;gap:6px}
 .bi-mute{width:26px;height:26px;right:7px;top:6px}
 .bi-title{font-size:14px}
 .bi-now{font-size:12px}
 .bi-body{padding-left:24px}
 .bi-log{font-size:12px}
 .bi-log li.sub{font-size:11px}
 .bi-hearts{padding:4px 7px}
 .bi-hearts svg{width:17px;height:15px}
 .bi-toast{top:auto;bottom:240px;max-width:calc(100vw - 40px);text-align:center;font-size:14px}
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
.bi-drive{display:none}
.bi-driving .bi-touch .bi-stick,.bi-driving .bi-touch .bi-btns{display:none}
.bi-driving .bi-drive{display:block}
.bi-dash{position:absolute;right:16px;bottom:16px;padding:10px 14px;display:flex;gap:16px;align-items:center}
.bi-dash b{display:block;font-size:22px;font-weight:800;line-height:1}
.bi-dash small{display:block;font-size:11px;color:#9b8a7a;margin-top:2px}
.bi-leave{pointer-events:auto;border:0;border-radius:999px;background:#f3e3c9;color:#5a4636;font:inherit;font-weight:700;font-size:13px;padding:7px 12px;cursor:pointer;margin-top:8px;display:none}
.bi-driving .bi-leave{display:inline-block}
.bi-pad{display:none}
.bi-pad button{pointer-events:auto;touch-action:none;position:absolute;border:0;border-radius:50%;font:inherit;font-weight:800;font-size:15px;background:rgba(255,250,240,.9);color:#3b2f27;box-shadow:0 2px 8px rgba(80,50,20,.2);width:76px;height:76px}
.bi-pad button.on{background:#f3e3c9;transform:scale(.94)}
.bi-pad .gas{background:#e8833a;color:#fff;width:92px;height:92px}
.bi-pad .gas.on{background:#c96a26}
@media (pointer:coarse){
 .bi-pad{display:block}
 .bi-pad .left{left:18px;bottom:34px}.bi-pad .right{left:108px;bottom:34px}
 .bi-pad .gas{right:18px;bottom:34px}.bi-pad .back{right:124px;bottom:30px;width:64px;height:64px;font-size:13px}
 .bi-dash{right:12px;bottom:auto;top:56px;padding:6px 12px;gap:12px}
 .bi-dash b{font-size:17px}
}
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
  private readonly hearts: HTMLDivElement;
  /** The quest card: folds to one line (place and current task), tap to open. */
  private readonly top: HTMLDivElement;
  private readonly nowEl: HTMLSpanElement;
  private lastNow = '';
  private lastHearts = '';
  private readonly muteBtn: HTMLButtonElement;
  /** Called when the sound button is pressed. */
  onMute: (() => void) | null = null;
  /** Called by the "Back to the island" button while driving. */
  onLeave: (() => void) | null = null;
  private kmh!: HTMLElement;
  private clock!: HTMLElement;
  private best!: HTMLElement;
  private lastDash = '';

  constructor(input: Input) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    const root = (this.root = document.createElement('div'));
    root.className = 'bi-hud';
    root.innerHTML = `
      <div class="bi-tl">
      <div class="bi-hearts" aria-label="Hearts"></div>
      <div class="bi-card bi-top">
        <button class="bi-head" aria-expanded="true"><span class="bi-chev"></span><span class="bi-headtext"><b class="bi-title">Beacon Island</b><span class="bi-now"></span></span></button>
        <button class="bi-mute" aria-label="Sound on or off"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8v4h3l4 3.5v-11L6 8Z" fill="currentColor"/><path class="on" d="M13 7.5a3.5 3.5 0 0 1 0 5M15.2 5.2a6.6 6.6 0 0 1 0 9.6"/><path class="off" d="m13.5 8 4 4m0-4-4 4"/></svg></button>
        <div class="bi-body">
          <ul class="bi-log"></ul>
          <div class="bi-inv"></div>
          <a class="bi-back" href="/">Frameslice demo</a>
        </div>
        <button class="bi-leave">Back to the island</button>
      </div>
      </div>
      <canvas class="bi-map" width="300" height="300"></canvas>
      <div class="bi-card bi-prompt"><span class="bi-key">E</span><span></span></div>
      <div class="bi-card bi-talk"><span class="bi-name"></span><div class="bi-text"></div><div class="bi-next"><span class="bi-desk">E or tap</span><span class="bi-phone">Tap</span> to go on</div></div>
      <div class="bi-card bi-toast"></div>
      <div class="bi-card bi-help"><b>WASD</b> or arrows to move, <b>Shift</b> to run<br><b>Space</b> to hop, <b>E</b> to talk, wheel to zoom</div>
      <div class="bi-end"><div class="bi-card"><h2>The light is back on</h2><p>Lumen's beam is turning again and the boats can find Beacon Island tonight. Thanks for playing.</p><button class="bi-btn">Keep exploring</button></div></div>
      <div class="bi-drive">
        <div class="bi-card bi-dash"><div><b class="kmh">0</b><small>km/h</small></div><div><b class="clock">0:00</b><small class="best">time</small></div></div>
        <div class="bi-pad"><button class="left" aria-label="Steer left">&#9664;</button><button class="right" aria-label="Steer right">&#9654;</button><button class="back">Back</button><button class="gas">Gas</button></div>
      </div>
      <div class="bi-touch">
        <div class="bi-stick"><div class="bi-nub"></div></div>
        <div class="bi-btns"><button class="bi-round hop">Hop</button><button class="bi-round talk idle">Talk</button></div>
      </div>`;
    document.body.appendChild(root);
    const q = <T extends Element>(s: string) => root.querySelector(s) as T;
    this.map = q('.bi-map');
    this.log = q('.bi-log');
    this.inv = q('.bi-inv');
    this.hearts = q('.bi-hearts');
    this.top = q('.bi-top');
    this.nowEl = q('.bi-now');
    const head = q<HTMLButtonElement>('.bi-head');
    const fold = (closed: boolean) => {
      this.top.classList.toggle('closed', closed);
      head.setAttribute('aria-expanded', String(!closed));
    };
    // Folded by default on phones and small windows, open on a desktop.
    fold(matchMedia('(pointer:coarse), (max-width: 700px), (max-height: 500px)').matches);
    head.addEventListener('click', () => fold(!this.top.classList.contains('closed')));
    this.muteBtn = q('.bi-mute');
    this.muteBtn.addEventListener('click', () => this.onMute?.());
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
    for (const k of ['gas', 'back', 'left', 'right'] as const) this.hold(q(`.bi-pad .${k}`), input, k);
    q<HTMLButtonElement>('.bi-leave').addEventListener('click', () => this.onLeave?.());
    this.kmh = q('.bi-dash .kmh');
    this.clock = q('.bi-dash .clock');
    this.best = q('.bi-dash .best');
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

  /** A driving button: held while the finger is on it. */
  private hold(btn: HTMLButtonElement, input: Input, key: keyof Input['pad']): void {
    const set = (on: boolean) => {
      input.pad[key] = on;
      btn.classList.toggle('on', on);
    };
    btn.addEventListener('pointerdown', e => {
      e.preventDefault();
      btn.setPointerCapture(e.pointerId);
      set(true);
    });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) btn.addEventListener(ev, () => set(false));
  }

  /** Shows or hides the driving layout (pad, speed and clock, leave button). */
  setDriving(on: boolean, input?: Input): void {
    this.root.classList.toggle('bi-driving', on);
    if (!on && input) for (const k of Object.keys(input.pad) as (keyof Input['pad'])[]) input.pad[k] = false;
  }

  dash(kmh: number, seconds: number, best: number): void {
    const t = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    const key = `${kmh}|${Math.floor(seconds)}|${best}`;
    if (key === this.lastDash) return;
    this.lastDash = key;
    this.kmh.textContent = String(kmh);
    this.clock.textContent = t(seconds);
    this.best.textContent = Number.isFinite(best) ? `best ${t(best)}` : 'time';
  }

  setLog(lines: LogLine[]): void {
    const key = JSON.stringify(lines);
    if (key === this.lastLog) return;
    this.lastLog = key;
    const now = lines.find(l => !l.done && !l.sub) ?? lines.find(l => !l.done);
    const nowText = now ? now.text : 'All done';
    this.nowEl.textContent = nowText;
    if (this.lastNow && nowText !== this.lastNow && this.top.classList.contains('closed')) {
      this.top.classList.remove('fresh');
      void this.top.offsetWidth;
      this.top.classList.add('fresh');
    }
    this.lastNow = nowText;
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

  setMuted(m: boolean): void {
    this.muteBtn.classList.toggle('muted', m);
  }

  /** Hearts in the forest; max 0 hides them. */
  /** The card's heading names the area Pip is in. */
  setPlace(name: string): void {
    const h = this.root.querySelector<HTMLElement>('.bi-title');
    if (h) h.textContent = name;
  }

  setHearts(n: number, max: number): void {
    const key = `${n}/${max}`;
    if (key === this.lastHearts) return;
    const hurt = this.lastHearts !== '' && n < Number(this.lastHearts.split('/')[0]);
    this.lastHearts = key;
    this.hearts.style.display = max > 0 ? 'flex' : 'none';
    const heart =
      '<path d="M11 19 2.6 10.6A5 5 0 0 1 11 4.1a5 5 0 0 1 8.4 6.5Z" fill="#e0362b" stroke="#7a1d16" stroke-width="1.5" stroke-linejoin="round"/><path d="M6 6.5a2.4 2.4 0 0 1 3-.6" stroke="#fff" stroke-width="1.6" fill="none" stroke-linecap="round" opacity=".8"/>';
    this.hearts.innerHTML = Array.from({ length: max }, (_, i) => `<svg viewBox="0 0 22 20" class="${i < n ? '' : 'lost'}">${heart}</svg>`).join('');
    if (hurt) {
      this.hearts.classList.remove('hurt');
      void this.hearts.offsetWidth;
      this.hearts.classList.add('hurt');
    }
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

  /** Shows a help line for a while (desktop only; phones have buttons). */
  showHelp(html: string, ms = 12000): void {
    this.help.innerHTML = html;
    this.help.style.opacity = '1';
    window.clearTimeout(this.helpTimer);
    this.helpTimer = window.setTimeout(() => (this.help.style.opacity = '0'), ms);
  }
  private helpTimer = 0;

  hideHelp(): void {
    this.help.style.opacity = '0';
  }

  showEnd(): void {
    this.endEl.style.display = 'grid';
  }
}
