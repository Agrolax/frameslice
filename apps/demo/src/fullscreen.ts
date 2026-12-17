/**
 * Full screen for the game view: a button in the scene's corner (and the F key)
 * puts the stage, with the canvas and its overlays, on the whole screen. Esc,
 * the button or F again brings it back. The canvas follows through the same
 * ResizeObserver as any other resize, so nothing else has to know.
 */
type Doc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> };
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
  const can = !!(el.requestFullscreen || el.webkitRequestFullscreen);
  if (!can) return () => {};
  const current = () => doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'stage-full';
  const label = document.createElement('span');
  button.append(label);
  const paint = () => {
    const on = current() === stage;
    button.innerHTML = on ? ICON_EXIT : ICON_ENTER;
    label.textContent = on ? EXIT : ENTER;
    button.append(label);
    button.setAttribute('aria-pressed', String(on));
    button.title = on ? `${EXIT} (Esc or F)` : `${ENTER} (F)`;
    stage.classList.toggle('is-full', on);
  };
  const toggle = () => {
    if (current()) void (doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
    else void (el.requestFullscreen?.({ navigationUI: 'hide' }) ?? el.webkitRequestFullscreen?.())?.catch(() => {});
    // Keyboard driving keeps working: the canvas gets focus back after the switch.
    stage.querySelector<HTMLCanvasElement>('canvas')?.focus({ preventScroll: true });
  };
  const key = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || e.code !== 'KeyF') return;
    e.preventDefault();
    toggle();
  };
  button.addEventListener('click', toggle);
  document.addEventListener('fullscreenchange', paint);
  document.addEventListener('webkitfullscreenchange', paint);
  window.addEventListener('keydown', key);
  stage.append(button);
  paint();
  return () => {
    button.remove();
    document.removeEventListener('fullscreenchange', paint);
    document.removeEventListener('webkitfullscreenchange', paint);
    window.removeEventListener('keydown', key);
  };
}
