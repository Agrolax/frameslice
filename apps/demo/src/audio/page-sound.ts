/**
 * Ties the sound to the page: one AudioContext for the page's life, the jeep's
 * sounds for each running scene, the inspector's switch and slider, a soft
 * tick on buttons, and silence while a bench runs.
 *
 * The audio work itself runs inside the scene's "audio" scheduler job, so it
 * shows on the dashboard like any other job. Making the noise loops is split
 * into slices across the first frames of that job too.
 */
import type { Room } from "../room";
import type { SoundState } from "./jeep-sound";
import { JeepSound } from "./jeep-sound";
import { Synth } from "./synth";

/** The part of the running scene that takes a sound player. */
export interface SoundHost {
  setSound(play: ((s: SoundState, dt: number) => void) | null, active?: () => boolean): void;
}

let synth: Synth | null = null;

/** The page's one synth, made on first use and listening for the first tap. */
function pageSynth(): Synth | null {
  if (typeof AudioContext !== "function") return null;
  if (!synth) {
    synth = new Synth();
    synth.unlockOnGesture();
    const s = synth;
    document.addEventListener(
      "pointerdown",
      (e) => {
        const t = e.target as Element | null;
        if (t?.closest?.('button, [role="button"], [role="radio"], [role="switch"], [role="tab"]'))
          s.click();
      },
      true,
    );
  }
  return synth;
}

/**
 * Starts the jeep's sound for one running scene. `busy` is true while a bench
 * runs. Returns a stop function.
 */
export function startPageSound(room: Room, host: SoundHost, busy: () => boolean): () => void {
  const s = pageSynth();
  if (!s) {
    room.patch({ canSound: false, soundNote: "Not in this browser" });
    return () => {};
  }
  const jeep = new JeepSound(s);
  const quiet = () => !s.audible || busy();

  host.setSound(
    (state, dt) => {
      if (s.building) s.build();
      jeep.update(state, dt);
    },
    () => !!s.ctx && !quiet(),
  );

  // An iPhone's silent switch mutes web pages' sound, whatever the volume.
  const ios =
    typeof navigator !== "undefined" &&
    (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
  const show = () => {
    const note = !s.settings.on
      ? null
      : busy()
        ? "Off while the bench runs"
        : !s.ctx
          ? "Starts on your first tap"
          : !s.ready
            ? "Starting"
            : ios
              ? "No sound? Turn off the silent switch"
              : null;
    room.patch({
      canSound: true,
      soundOn: s.settings.on,
      soundVolume: s.settings.volume,
      soundNote: note,
    });
  };
  room.setActions({
    setSoundOn: (on) => s.setOn(on),
    setSoundVolume: (v) => s.setVolume(v),
  });
  const off = s.subscribe(show);
  show();

  // The bench and the mute switch stop the job; this stops what it left playing.
  let wasQuiet = false;
  const timer = setInterval(() => {
    const q = quiet();
    if (q && !wasQuiet) jeep.stop();
    s.setHeld(busy());
    wasQuiet = q;
    show();
  }, 250);

  return () => {
    clearInterval(timer);
    off();
    host.setSound(null);
    jeep.stop();
    room.setActions({ setSoundOn: undefined, setSoundVolume: undefined });
  };
}
