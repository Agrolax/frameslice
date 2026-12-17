/**
 * Full screen for the game view: a button in the scene's corner (and the F key)
 * puts the stage, with the canvas and its overlays, on the whole screen. Esc,
 * the button or F again brings it back. The canvas follows through the same
 * ResizeObserver as any other resize, so nothing else has to know.
 *
 * On a phone it also turns the view to landscape where the browser allows it
 * (Android Chrome: screen.orientation.lock, which only works while full
 * screen). iPhone Safari has no full screen for page elements, so there the
 * button fills the browser window with the game instead and, while the phone
 * is held upright, asks to turn it sideways.
 */
import { isTouchScreen } from './touchpad';
type Doc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> };
type Orient = ScreenOrientation & { lock?: (o: string) => Promise<void> };
type El = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };

const ENTER = 'Full screen';
const EXIT = 'Exit full screen';
// Corner arrows, drawn as strokes so they follow the button's text colour.
const ICON_ENTER =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>';
const ICON_EXIT =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/></svg>';

export function mountFullscreen(stage: HTMLElement): () => void {
  const doc = document as Doc;
  const el = stage as El;
  const real = !!(el.requestFullscreen || el.webkitRequestFullscreen);
  const current = () => doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
  /** Filling the window without the Fullscreen API (iPhone, or when the browser says no). */
  let pseudo = false;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'stage-full';
  const label = document.createElement('span');
  button.append(label);
  const turn = document.createElement('p');
  turn.className = 'stage-turn';
  turn.textContent = 'Turn your phone sideways for the full view';
  const isOn = () => pseudo || current() === stage;
  const paint = () => {
    const on = isOn();
    button.innerHTML = on ? ICON_EXIT : ICON_ENTER;
    label.textContent = on ? EXIT : ENTER;
    button.append(label);
    button.setAttribute('aria-pressed', String(on));
    button.title = on ? `${EXIT} (Esc or F)` : `${ENTER} (F)`;
    stage.classList.toggle('is-full', on);
    stage.classList.toggle('is-pseudo-full', pseudo);
    document.documentElement.classList.toggle('stage-pseudo-full', pseudo);
  };
  const lockLandscape = () => {
    if (!isTouchScreen()) return;
    const o = screen.orientation as Orient | undefined;
    void o?.lock?.('landscape')?.catch(() => {});
  };
  const enterPseudo = () => {
    pseudo = true;
    paint();
  };
  const toggle = () => {
    if (pseudo) {
      pseudo = false;
      paint();
    } else if (current()) {
      void (doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
    } else if (real) {
      const p = el.requestFullscreen?.({ navigationUI: 'hide' }) ?? el.webkitRequestFullscreen?.();
      if (p) void p.then(lockLandscape, enterPseudo);
      else lockLandscape();
    } else enterPseudo();
    // Keyboard driving keeps working: the canvas gets focus back after the switch.
    stage.querySelector<HTMLCanvasElement>('canvas')?.focus({ preventScroll: true });
  };
  const key = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (e.code === 'Escape' && pseudo) {
      toggle();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || e.code !== 'KeyF') return;
    e.preventDefault();
    toggle();
  };
  const changed = () => {
    if (!current()) (screen.orientation as Orient | undefined)?.unlock?.();
    paint();
  };
  button.addEventListener('click', toggle);
  document.addEventListener('fullscreenchange', changed);
  document.addEventListener('webkitfullscreenchange', changed);
  window.addEventListener('keydown', key);
  stage.append(turn, button);
  paint();
  return () => {
    button.remove();
    turn.remove();
    document.removeEventListener('fullscreenchange', changed);
    document.removeEventListener('webkitfullscreenchange', changed);
    window.removeEventListener('keydown', key);
  };
}
