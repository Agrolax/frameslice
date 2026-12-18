/**
 * Driving controls on the page: arrow keys or WASD, Space to brake, Shift
 * to boost (Bruno's; it also works while the autopilot drives), P to
 * hand the wheel back to the autopilot, R for a barrel roll in the air. On a touch screen, a stick and
 * buttons float over the scene (touchpad.ts). Without them (no stage given),
 * holding the left or right half of the scene steers that way while driving
 * forward, and both halves brake. Any key or touch turns the autopilot off.
 */
import type { DriveInput } from './scene/vehicle';
import { isTouchScreen, mountTouchPad, type PadState } from './touchpad';

export interface DriveSink {
  input(i: DriveInput): void;
  autopilot(on: boolean): void;
}

const KEYS: Record<string, 'up' | 'down' | 'left' | 'right' | 'brake' | 'boost' | 'roll'> = {
  ArrowUp: 'up',
  KeyW: 'up',
  ArrowDown: 'down',
  KeyS: 'down',
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
  Space: 'brake',
  ShiftLeft: 'boost',
  ShiftRight: 'boost',
  KeyR: 'roll',
};

/** Starts listening; returns a function that stops. */
export function attachControls(target: HTMLElement, sink: DriveSink, stage?: HTMLElement): () => void {
  const held = new Set<string>();
  const touches = new Map<number, 'left' | 'right'>();
  const pad: PadState = { throttle: 0, steer: 0, brake: false, boost: false, roll: false };

  const send = () => {
    let throttle = 0;
    let steer = 0;
    let brake = held.has('brake');
    if (held.has('up')) throttle += 1;
    if (held.has('down')) throttle -= 1;
    // Heading grows to the left (see vehicle.ts), so "left" is +1.
    if (held.has('left')) steer += 1;
    if (held.has('right')) steer -= 1;
    if (touches.size > 0) {
      const sides = new Set(touches.values());
      if (sides.size === 2) brake = true;
      else {
        throttle = 1;
        steer = sides.has('left') ? 1 : -1;
      }
    }
    throttle = Math.max(-1, Math.min(1, throttle + pad.throttle));
    steer = Math.max(-1, Math.min(1, steer + pad.steer));
    sink.input({
      throttle,
      steer,
      brake: brake || pad.brake,
      boost: held.has('boost') || pad.boost,
      roll: held.has('roll') || pad.roll,
    });
  };

  // Touch screens get the floating stick and buttons; a touch on any other
  // screen (a laptop with a touch panel) brings them up too.
  const touchpad = stage
    ? mountTouchPad(stage, {
        change: p => {
          Object.assign(pad, p);
          send();
        },
        autopilot: () => {
          held.clear();
          sink.autopilot(true);
        },
      })
    : null;
  if (touchpad && isTouchScreen()) touchpad.show();

  const typing = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement | null;
    return !!el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
  };
  const down = (e: KeyboardEvent) => {
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.code === 'KeyP') {
      held.clear();
      sink.autopilot(true);
      return;
    }
    const k = KEYS[e.code];
    if (!k) return;
    e.preventDefault();
    if (!held.has(k)) {
      held.add(k);
      send();
    }
  };
  const up = (e: KeyboardEvent) => {
    const k = KEYS[e.code];
    if (k && held.delete(k)) send();
  };
  const blur = () => {
    if (held.size === 0 && touches.size === 0) return;
    held.clear();
    touches.clear();
    send();
  };
  const pDown = (e: PointerEvent) => {
    if (e.pointerType !== 'touch') return;
    if (touchpad) {
      touchpad.show();
      return;
    }
    const r = target.getBoundingClientRect();
    touches.set(e.pointerId, e.clientX - r.left < r.width / 2 ? 'left' : 'right');
    send();
  };
  const pUp = (e: PointerEvent) => {
    if (touches.delete(e.pointerId)) send();
  };

  window.addEventListener('keydown', down);
  window.addEventListener('keyup', up);
  window.addEventListener('blur', blur);
  target.addEventListener('pointerdown', pDown);
  window.addEventListener('pointerup', pUp);
  window.addEventListener('pointercancel', pUp);
  return () => {
    touchpad?.dispose();
    window.removeEventListener('keydown', down);
    window.removeEventListener('keyup', up);
    window.removeEventListener('blur', blur);
    target.removeEventListener('pointerdown', pDown);
    window.removeEventListener('pointerup', pUp);
    window.removeEventListener('pointercancel', pUp);
  };
}
