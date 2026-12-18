# Sounds

Every sound in the jeep world is made in code while the page runs, with the
browser's Web Audio API. There are no recordings, no sound files and no
third-party audio, so there is nothing to license. There is no music.

The code is in `apps/demo/src/audio/`: `synth.ts` makes the noise and the
one-shot sounds, `jeep-sound.ts` turns what the jeep and the sky are doing
into levels and pitches, and `page-sound.ts` ties it to the page.

## How each sound is made

| Sound | Made from |
|---|---|
| Engine | Two slightly detuned sawtooth waves and a triangle sub an octave down, through soft clipping and a low-pass filter that opens with throttle. The pitch climbs through six made-up gears. |
| Gear change | A short dip in pitch and level, and a low click. |
| Boost | A band of white noise that rises over the engine. |
| Gravel | Brown noise through a low-pass, louder with speed while the wheels touch the ground. |
| Skid | White noise through a band-pass, louder with sideways slide or hard braking, panned to the side of the slide. |
| Mud splash | Short bursts of filtered noise in puddles. |
| Wind | Pink noise through a band-pass whose level and pitch rise with speed and in the air. |
| Landing | A falling sine thud, a noise crunch and two short spring creaks, louder after a longer fall. |
| Self-righting | A rising whoosh of noise, then a bump. |
| Barrel roll | Two noise whooshes, one sweeping up on the left and one sweeping down on the right, so it swings across as the jeep turns over. |
| Rain | Two layers of white and pink noise, high and low. |
| Thunder | A long burst of brown noise with a falling filter, a moment after each lightning strike. |
| Snow wind | Pink noise in slow gusts. |
| Breeze | Faint pink noise over the fields the rest of the time. |
| Button tick | A very short triangle-wave blip. |

The noise loops are three seconds of white, pink (Paul Kellet's filter) and
brown noise from a fixed seed, so they are the same on every device. Their
ends fade into their starts so they loop without a click.

## How it runs

- Sound starts on the first tap or key press, because browsers only allow
  audio after the user does something.
- The scene's **Sound** job (`audio`) feeds the sound each frame. It is a
  low-priority CPU job, so the scheduler can skip it when the frame is full
  and it shows on the dashboard with the other jobs. Making the noise loops is
  split into slices across the job's first runs.
- The job is idle while the sound is off and while a bench runs, and the page
  is silent then, so bench numbers match a silent page.
- The Scene tab of the inspector has the on and off switch and the volume.
  Both are remembered in this browser.
- Sound plays only when the scene runs on the page's main thread
  (`?worker=1` has no Web Audio).
