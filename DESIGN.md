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
- Subtitles are a track of their own in the document (`Project.subtitles`), not clips: one style for all, no layers, and
  no two at the same time. They are optional, so a project without them is the document it always was. The scene has
  them as its last layer, `src/render/subtitles.ts` divides the lines to fit the frame, and from there on they are titles.
  They do not make the film longer, and tags in files (`<i>`, `{\an8}`) are removed.
- Text for a subtitle track inside a file goes only into WebM. mpv and FFmpeg read what mediabunny writes there. In
  Matroska it has an old codec name that FFmpeg does not know, and from MP4 neither of them shows it.
- Text is divided by ourselves (`src/render/text-wrap.ts`), because a canvas does not do it: at spaces, between the
  signs of Chinese, Japanese and Thai, and in the middle of a word only when it does not fit on a line.

### What happens to subtitles when clips move

A subtitle belongs to the picture that it is shown with, so it follows the **lead track**: the lowest video track that
has clips, or without any the highest audio track that has clips.

| Operation | Subtitles |
| --- | --- |
| Ripple delete, ripple trim shorter, close a gap on the lead track | That time is taken out of them too: those inside it go, those that cross it are shortened, later ones move with the clips |
| The same on another track | Stay |
| Ripple trim longer on the lead track | Later ones move with the clips, and one that crosses the edge is shown longer |
| Insert mode, which makes room on every track | Room is made in them too; one that is on the screen there is divided |
| Spacer on all tracks | Those that start at or after the pointer move; the tightest gap, of subtitles too, is the limit |
| Spacer with Ctrl, on one track | Stay; on the subtitle track only the subtitles move |
| Moving, trimming or deleting a clip without ripple | Stay, unless they are selected too |
| Split everything at the playhead | Stay whole; a subtitle is divided when it is selected or clicked with the razor, and both parts keep the text |
| Another frame rate | Stay at the same time |
| Another frame size | Letters, outline and margins change along, so that the look stays the same |

Subtitles never overwrite each other. One that is dropped on another goes to the nearest free place, and a trim stops at
the neighbour. A locked subtitle track stays as it is in all of these cases, except for another frame rate or size.

## Style

- Text, comments and interface are in plain British English.
