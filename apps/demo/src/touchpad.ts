/**
 * Touch controls over the game view, shown only on touch screens (phones and
 * tablets). The look follows Bruno Simon's folio-2025 on a phone: a white ring
 * with a soft dark outline that appears under your thumb (his "nipple", which
 * he draws around the car in 3D; ours is a flat overlay so it works the same
 * in the worker), and round buttons on the other side.
 *
 * Left side: put a thumb anywhere and drag. Up drives forward, the side you
 * lean to steers, pulling down reverses, like his ring: the further you drag,
 * the harder it pulls. Right side: hold Boost, hold Brake, tap Autopilot.
 */

export interface PadState {
  throttle: number;
  steer: number;
  brake: boolean;
  boost: boolean;
  roll: boolean;
}

export interface PadSink {
  change(s: PadState): void;
  autopilot(): void;
}

/** How far the knob can go from the ring's centre, in CSS pixels. */
const REACH = 52;
/** Below this share of the reach the stick does nothing. */
const DEAD = 0.16;

/** True on phones and tablets: the main pointer is a finger and nothing hovers. */
export function isTouchScreen(): boolean {
  if (typeof matchMedia !== 'function') return false;
  return matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && matchMedia('(hover: none)').matches);
}

/** The stick's direction turned into the drive the jeep understands (pure, tested). */
export function stickToDrive(dx: number, dy: number): { throttle: number; steer: number } {
  const dist = Math.hypot(dx, dy);
  const mag = Math.min(1, dist / REACH);
  if (mag < DEAD) return { throttle: 0, steer: 0 };
  const nx = dx / REACH;
  const ny = dy / REACH;
  // Heading grows to the left (see vehicle.ts), so a thumb to the left is +1.
  const steer = Math.max(-1, Math.min(1, -nx / 0.75));
  // Like Bruno's ring: leaning sideways still drives forward; pulling down reverses.
  const throttle = ny > 0.45 ? -mag : mag;
  return { throttle, steer };
}

const BOLT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>';
const STOP = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>';
const ROLL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v4h-4"/></svg>';
const AUTO = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.2"/><path d="M12 3.5v6.3M5 15l5.2-2M19 15l-5.2-2"/></svg>';

export function mountTouchPad(stage: HTMLElement, sink: PadSink): { show(): void; dispose(): void } {
  const root = document.createElement('div');
  root.className = 'touchpad';
  root.hidden = true;

  // Left: where a thumb lands, the ring appears.
  const zone = document.createElement('div');
  zone.className = 'touchpad-zone';
  zone.setAttribute('aria-hidden', 'true');
  const ring = document.createElement('div');
  ring.className = 'touchpad-ring is-resting';
  const knob = document.createElement('div');
  knob.className = 'touchpad-knob';
  ring.append(knob);
  const hint = document.createElement('p');
  hint.className = 'touchpad-hint';
  hint.textContent = 'Drag to drive';
  zone.append(ring, hint);

  // Right: hold-to-use buttons.
  const buttons = document.createElement('div');
  buttons.className = 'touchpad-buttons';
  const make = (cls: string, label: string, icon: string) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `touchpad-btn ${cls}`;
    b.innerHTML = `${icon}<span>${label}</span>`;
    b.setAttribute('aria-label', label);
    buttons.append(b);
    return b;
  };
  const auto = make('is-auto', 'Autopilot', AUTO);
  const brake = make('is-brake', 'Brake', STOP);
  const boost = make('is-boost', 'Boost', BOLT);
  const roll = make('is-roll', 'Roll', ROLL);
  root.append(zone, buttons);
  stage.append(root);

  const state: PadState = { throttle: 0, steer: 0, brake: false, boost: false, roll: false };
  const emit = () => sink.change({ ...state });

  // ---- the stick
  let stickId: number | null = null;
  let ox = 0;
  let oy = 0;
  const place = (x: number, y: number) => {
    ring.style.left = `${x}px`;
    ring.style.top = `${y}px`;
  };
  const rest = () => {
    ring.classList.add('is-resting');
    ring.style.left = '';
    ring.style.top = '';
    knob.style.transform = '';
  };
  zone.addEventListener('pointerdown', e => {
    if (stickId !== null) return;
    e.preventDefault();
    stickId = e.pointerId;
    zone.setPointerCapture(e.pointerId);
    const r = zone.getBoundingClientRect();
    // Keep the whole ring inside the zone.
    const m = REACH + 12;
    ox = Math.max(m, Math.min(r.width - m, e.clientX - r.left));
    oy = Math.max(m, Math.min(r.height - m, e.clientY - r.top));
    ring.classList.remove('is-resting');
    hint.hidden = true;
    place(ox, oy);
    move(e);
  });
  const move = (e: PointerEvent) => {
    if (e.pointerId !== stickId) return;
    const r = zone.getBoundingClientRect();
    let dx = e.clientX - r.left - ox;
    let dy = e.clientY - r.top - oy;
    const d = Math.hypot(dx, dy);
    if (d > REACH) {
      dx *= REACH / d;
      dy *= REACH / d;
    }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    const drive = stickToDrive(dx, dy);
    if (drive.throttle !== state.throttle || drive.steer !== state.steer) {
      state.throttle = drive.throttle;
      state.steer = drive.steer;
      if (drive.throttle !== 0 || drive.steer !== 0) auto.setAttribute('aria-pressed', 'false');
      emit();
    }
  };
  const end = (e: PointerEvent) => {
    if (e.pointerId !== stickId) return;
    stickId = null;
    rest();
    state.throttle = 0;
    state.steer = 0;
    emit();
  };
  zone.addEventListener('pointermove', move);
  zone.addEventListener('pointerup', end);
  zone.addEventListener('pointercancel', end);

  // ---- hold buttons
  const hold = (b: HTMLButtonElement, key: 'brake' | 'boost' | 'roll') => {
    const on = (e: PointerEvent) => {
      e.preventDefault();
      b.setPointerCapture(e.pointerId);
      b.classList.add('is-down');
      state[key] = true;
      if (key === 'brake') auto.setAttribute('aria-pressed', 'false');
      emit();
    };
    const off = () => {
      if (!state[key]) return;
      b.classList.remove('is-down');
      state[key] = false;
      emit();
    };
    b.addEventListener('pointerdown', on);
    b.addEventListener('pointerup', off);
    b.addEventListener('pointercancel', off);
    b.addEventListener('lostpointercapture', off);
    // A keyboard or switch user can still press them.
    b.addEventListener('click', e => {
      if (e.detail !== 0) return;
      state[key] = !state[key];
      b.classList.toggle('is-down', state[key]);
      emit();
    });
  };
  hold(brake, 'brake');
  hold(boost, 'boost');
  hold(roll, 'roll');
  auto.setAttribute('aria-pressed', 'true');
  auto.addEventListener('click', () => {
    auto.setAttribute('aria-pressed', 'true');
    sink.autopilot();
  });
  // No long-press menu or text selection on the controls.
  root.addEventListener('contextmenu', e => e.preventDefault());

  return {
    show() {
      if (!root.hidden) return;
      root.hidden = false;
      document.body.classList.add('has-touchpad');
    },
    dispose() {
      root.remove();
      document.body.classList.remove('has-touchpad');
    },
  };
}
