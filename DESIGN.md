# Design

A non-linear video editor in the spirit of Kdenlive that runs completely in the browser.
It is a folder of static files, hosted at <https://vidr.nl/editor/>. There is no backend: media
never leaves the user's computer.

## Hard rules

- **No network.** After the page has loaded, the app makes no requests. No CDN, web fonts, analytics or telemetry.
- **The site's Content-Security-Policy is `default-src 'self'`.** So no `blob:` or `data:` URLs for images, media,
  workers, styles or fonts; no inline `<style>` or `<script>`; no `eval`; no WebAssembly. Draw pictures into a
  `<canvas>`. `element.style.x = …` (what React's `style` prop does) is allowed. `<a download href="blob:…">` is allowed.
  `npm run preview` serves the build with this policy and the end-to-end tests run against it.
- The base path is `/editor/`. Refer to files through imports or `import.meta.env.BASE_URL`.
- No SharedArrayBuffer: the site does not send the COOP and COEP headers.
- Runs in current Chrome, Edge and Firefox; use feature detection for File System Access, OPFS and codecs. Say
  clearly what is missing where a feature cannot work.
- Firefox converts pictures to RGB as it decodes them and ignores the colour space that WebCodecs is given. So
  `src/media/tagging-decoder.ts` writes the colour matrix into the video data itself for files that do not name one.
- Never read `AudioContext.outputLatency` in Firefox on Linux, nor call `getOutputTimestamp()`, which reads it too:
  the first read can hang the page for ever, whenever it is done. `src/playback/audio-playback.ts` takes a usual value.
- `tests/firefox/` drives the installed Firefox through WebDriver BiDi with a small client of its own; Playwright only
  runs the tests.
- Close every `VideoFrame`, `VideoSample`, `AudioData` and `ImageBitmap`. A leaked frame stalls the decoder.
- Runtime dependencies are `mediabunny`, `react` and `react-dom`. Do not add others.

## Modules

`src/core/types.ts` is the document, `src/core/contracts.ts` the interfaces between modules, and
`src/core/effect-defs.ts` the list of effects.

| Folder | Job |
| --- | --- |
| `src/core` | document, pure editing operations, evaluation at a time, store with undo |
| `src/media` | import, probing, finding files again, decoding, thumbnails, waveforms |
| `src/render` | WebGL2 compositor: layers, blending, effects, transitions, titles |
| `src/audio` | the mix as a Web Audio graph, the same for preview and export |
| `src/playback` | clock and transport for the project and clip monitors |
| `src/record` | microphone, the file of a recording as it is made, its place on the timeline |
| `src/export` | renders the timeline to a file |
| `src/export/aac` | AAC-LC encoder in a worker, for browsers without one |
| `src/persist` | autosave, project list, project files |
| `src/ui` | React interface |

`core` imports nothing from the other folders and runs in Node. `ui` contains no editing logic: it calls `ops`
through `store.edit`.

## Decisions

- Timeline positions are integer frames; source positions are seconds.
- Preview and export share `evaluateScene`, the compositor and the audio graph, so what you see is what you get.
- The audio clock is the master during playback; pictures are dropped when decoding cannot keep up.
- Export is frame-exact and not tied to real time.
- AAC: the browser's own encoder where it takes the settings, else ours, registered with mediabunny. It is written from
  ISO/IEC 14496-3 and copies no other encoder, because those have other licences. For each packet it works out the noise
  that is masked, then searches for the evenest quality that fits the bit reservoir. The first packet comes 1024 samples
  before the sound; its negative time becomes an edit list, which keeps the sound in time to the sample.
- Sound that keeps its pitch (`src/audio/stretch`) is computed in blocks of 3.5 s on a grid that starts at the beginning
  of the file. A block depends only on the source around it. That makes a seek, a split clip, the preview and the export
  give the same samples. Blocks are made in a worker from our own origin, or in small slices in the page without one.
- Every read of a file puts its sound at the same sample. Matroska and WebM round times to a millisecond, so the reader
  moves packets to a common grid (`src/media/frame-grid.ts`).
- A recording is captured with `MediaStreamTrackProcessor` where the page has one (Chrome), because it says when each block
  was picked up. Elsewhere an AudioWorklet from our own origin (`src/record/collector.worklet.ts`) collects the samples and
  the time is worked out from the audio clock, which is less exact. That context has nothing to do with playback, so it
  never touches `outputLatency` in Firefox.
- A worker writes the samples to `recordings/<id>.wav` in OPFS as they come, 24 bits, with a note next to it about the
  project and the place. Nothing piles up in memory. A Web Lock says that a recording is still being made; a file without
  one belongs to a page that was closed or crashed, and is offered at the next start. When all is well the project is
  stored with the new clip, and only then the file is moved to where the other local copies are: a copy there that no
  stored project knows is deleted. If the project cannot be stored, the recording stays where it is and is offered again.
- The place of a recording (`src/record/alignment.ts`): each second gives the median distance from the microphone's sample
  count to the page's clock, and from that clock to the position of playback. Playback begins with the last second of the
  count-in being recorded already, and the clip starts at the frame where playback did, not at the start of the file.
- The microphone and the sound output have clocks of their own. Their difference is the median slope of those distances,
  measured against what was sent to the output, not what is heard: the browser's guess of the delay in between wanders by
  some milliseconds. If the difference adds up to 8 ms or more, the file is resampled when the recording ends.
- An asset that was recorded has `recorded: true`. That only changes messages: nobody has the file elsewhere.
- Loudness (`src/audio/loudness.ts`) has the filters of BS.1770 worked out for any sample rate, and true peak with four
  times oversampling. The filter for that has the same window as ffmpeg's resampler, so the peaks can be compared with
  its. The tests compare with `ebur128` for loudness; `loudnorm` resamples first and reads up to some tenths less.
- Normalising an export is one gain for the whole mix, from a first pass over the sound. It never limits or compresses:
  if the peaks are in the way, it stays softer and says so.
- Text, comments and interface are in plain British English.
