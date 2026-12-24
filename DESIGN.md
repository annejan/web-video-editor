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
| `src/scopes` | waveform, vectorscope and histogram of a picture, in a worker |
| `src/audio` | the mix as a Web Audio graph, the same for preview and export |
| `src/playback` | clock and transport for the project and clip monitors |
| `src/export` | renders the timeline to a file |
| `src/export/aac` | AAC-LC encoder in a worker, for browsers without one |
| `src/persist` | autosave, project list, project files |
| `src/ui` | React interface |

`core` imports nothing from the other folders and runs in Node. `ui` contains no editing logic: it calls `ops`
through `store.edit`.

## Decisions

- Timeline positions are integer frames; source positions are seconds.
- Preview and export share `evaluateScene`, the compositor and the audio graph, so what you see is what you get.
- A look-up table is part of the project, not a file next to it: `Project.luts` holds each table once and effects refer to
  it by id. Its numbers are 16-bit steps between its lowest and highest value, in base64: 2.2 MB for the largest cube, and
  an error far below one step of 8 bits. An operation that takes away the last use of a table takes the table along;
  undo keeps whole projects, so it brings both back. Equal tables become one.
- Curves and look-up tables are float textures without filtering. The shaders interpolate themselves: tetrahedral for cubes,
  as ffmpeg's `lut3d` does, because filters for float textures are optional in WebGL2 and those for 8 bits too coarse.
- Curves are cubic with the slopes of Steffen, which never overshoot between two points. The table for the shader has 1021
  entries, so that each of the 256 levels has one of its own. The curve of a channel comes before the master curve.
- The scopes measure what the compositor drew. It copies every fourth pixel or so of the finished frame, without averages,
  which would be colours that are not in the picture. The copy comes back through a buffer and a fence, so nothing
  waits for the graphics card. When a step is late the newest picture wins, and the last one is always measured.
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
- Text, comments and interface are in plain British English.
