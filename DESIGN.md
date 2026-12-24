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
| `src/proxy` | makes small copies of heavy videos in a worker, one at a time |
| `src/record` | microphone, the file of a recording as it is made, its place on the timeline |
| `src/export` | renders the timeline to a file |
| `src/export/aac` | AAC-LC encoder in a worker, for browsers without one |
| `src/persist` | autosave, project list, project files |
| `src/bundle` | a project with its media in one ZIP file: writing, reading, putting the files in place |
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
- `reversed` and `frozen` are optional flags of a media clip, so older projects read as before. `sourceIn` is always the
  moment in the source where the clip's first frame begins: a reversed clip goes back from there, a freeze frame stays
  there. So trimming the end, splitting and changing the speed never have to change it. All that reads the source goes
  through `sourceStep`, `pictureTime` and `sourceRange` in `src/core/ops/query.ts`; do not work with `speed` alone.
- A reversed clip shows exactly the pictures that it shows forwards. Fades, keyframes, effects and transitions keep their
  place on the timeline. In a linked group whose clips start or end at different moments, the clips also swap places
  around the middle of the group, which keeps picture and sound together.
- A freeze frame refers to a moment in the file, not to a stored picture. Putting one in works like "insert": it splits
  the clips on all unlocked tracks and moves everything later, so that picture, sound and music stay in time after it. The
  sound is silent meanwhile. A locked track stays as it is. "Hold the first or last picture" is the same at the edge of a
  clip.
- Pictures backwards (`src/media/backward-run.ts`): a film is cut into passages of about 50 pictures in 1080p, as many
  as fit in 60% of the memory allowed for a stream (256 MB), and 85% in an export. Each is decoded from the key frame before it, and what comes
  before the passage is closed at once. While one is shown, the next two are decoded side by side. A passage that has to
  drop pictures, because there are more of them than expected or because another stream wants memory, leaves a gap that is
  decoded on its own; starting afresh would make playback stand still. When playback asks for
  more than the decoder can give, passages become longer and keep every second, third… picture: an even, lower rate
  instead of stops. The export never leaves out any. Decoders in software are preferred here, because those in hardware
  lend out only a few pictures at a time.
- Sound backwards (`src/audio/reversed-stream.ts`): pieces of 4 s on a grid that belongs to the file, each decoded with a
  run-up. Its samples are those of the clip played forwards, in the other order; with kept pitch as well.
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
- "Save with all files" makes a ZIP file (`src/bundle`), because then everybody can get the original files out of it with what
  is on every computer, also when this editor is gone. The files in it are stored, not compressed: media hardly get smaller,
  and it stays possible to see that they are the originals. The name ends in `.vidr.zip`: beside `.vidr.json` it says whose it
  is, and the last part lets every system open it. Any other `.zip` is accepted too, because no media come in one.
- In it are `<project>.vidr.json`, an ordinary project file with one more field, and the media in `media/`. That field,
  `files`, says for each asset where its file is and how large. Older versions of the editor ignore it. The project file
  can therefore also be opened by itself after unpacking, with Find files for the media. That list then tells which file is
  which, because the names of some are changed.
- Names in the archive are made safe for Linux, macOS and Windows (`src/bundle/names.ts`); the real ones are in the project.
  The assets that are left out by choice are left out of the project in the archive too, so that nothing is missing there.
  Those that cannot be read stay in it as missing, because clips use them.
- The archive is written from the start to the end, 4 MB at a time. Only the checksum in front of each file is filled in
  afterwards, because some programs cannot read stored files with the checksum behind them. The list of contents comes last,
  and the browser puts the file in its place only when it is complete, so what was cancelled never looks like an archive.
- A file that is read may be damaged or made to do harm. The reader (`src/bundle/zip-reader.ts`) compares all numbers with
  each other and with the size of the file, refuses entries that overlap, lead outside, or are there twice, and never
  unpacks more than the list says. The checksum of each file that is taken from it is checked before the project is opened.
- Opening copies the media into the browser's storage, where recordings and files without a handle are. Reading them from the
  archive in its place would save room, but it is not robust: Firefox has no lasting handle to a file, Chrome asks for
  permission again after a restart, saving over the archive would move everything in it, and an archive is just what people
  put on a stick or throw away. The records about the copies are written together when all of them are complete; until then
  they are left-over files, which the next start deletes. One tab at a time does this: a second one waits and then finds
  the files of the first.
- **Every worker is started with `keepWorker` and ended with `endWorker`** (`src/core/keep-worker.ts`). Firefox stops a
  worker that nothing on the page refers to, also while it waits for the disk, and tells nobody. A promise that waits for
  its answer is no reference. With a slow disk none of 24 such workers answered, and all 24 that were kept did.
- **The clean-up of stored files leaves alone what this page brought in** (`arrived` in `src/media/storage.ts`). It reads
  all projects first, which takes long on a slow disk, and a file that comes in meanwhile is in none of them. Neither is a
  file of an import that is still reading the others. Before each file it asks again whether another tab has opened.
- **Whatever goes into the browser's own storage is written in place by a worker** (`createFile` in
  `src/media/delivery-file.ts`, and `StoreTarget` for proxies): copies of imported files, bundles, temporary files of an
  export. Only a browser that cannot do that writes from the page. When the disk gets full
  while a page writes there with `createWritable`, Chrome makes room by deleting everything that the site has stored: all
  projects and voice-overs. For what a worker writes it does not, nor for a file that the user chose. Seen with a disk of
  200 MB, also without any code of ours; `tests/e2e/bundle-safety.spec.ts` watches that no page does it again.
- **Nor does a worker take the last of the disk.** Chrome deletes everything also when a record does not fit in IndexedDB
  because the disk is full, for example the autosave after a voice-over that filled it. So whoever writes a large file, a
  copy, export, bundle, proxy or recording, holds 16 MB in `spare/` meanwhile (`src/media/spare-room.ts`), stops when there
  is hardly anything besides, and gives them back at the end. A file that did not fit is emptied at once by its worker, not
  when the page gets to it. `tests/e2e/storage.spec.ts` does this on a real disk of 1000 MB. When another program fills the
  disk, nothing helps: with 200 MB in storage, opening the editor was enough for Chrome to delete all. Being granted
  persistent storage made no difference.
- Nothing that is in the browser already is replaced by a bundle:

  | In this browser | What happens |
  | --- | --- |
  | No such project | Opens with its own id |
  | The same project, unchanged | Opens, or stays open. It keeps using its own files; only those that are missing come from the bundle |
  | The same project, but one of its files was changed on the disk since | Opens as a copy that has the file from the bundle |
  | The same project, changed, or open in another tab | Opens as a copy with "(from file)" behind its name |
  | A file for the same asset, with equal size and checksum | Used from here, not copied |
  | A file for the same asset that differs, cannot be read, or is still being copied into the browser | Stays as it is. The one from the bundle gets an id of its own |

  So opening a bundle again after an edit gives another copy of the project each time, but not of its files.
- Chrome answers every site that 10 GB are free, whatever is true. For more than that `hasRoom` in `src/media/storage.ts` asks
  for an empty file of the size, into which nothing is written: that is refused at once if the site may not store so much.
  Whether the disk has room is only known when it is full. Copies, bundles and proxies all ask it.
- Loudness (`src/audio/loudness.ts`) has the filters of BS.1770 worked out for any sample rate, and true peak with four
  times oversampling. The filter for that has the same window as ffmpeg's resampler, so the peaks can be compared with
  its. The tests compare with `ebur128` for loudness; `loudnorm` resamples first and reads up to some tenths less.
- Normalising an export is one gain for the whole mix, from a first pass over the sound. It never limits or compresses:
  if the peaks are in the way, it stays softer and says so.

### Proxies

- A proxy is a copy of a video with every picture a key frame and at most 960 pixels on the long side. Any picture then
  costs one small picture to decode: forwards, backwards or after a jump. Measured on a laptop, 4K with a key frame every
  250 pictures, before and after: 239 to 326 of 446 pictures dropped when reversed, and none; 0.6 s to a picture after a
  jump, and 0.006 s.
- **Only a preview gets one.** `FrameSource.get()` reads the original unless the request says `preview`, and only
  `src/playback/picture.ts` says that. So exports, thumbnails and whatever comes later use the original without having to
  think of it. Sound never comes from a proxy, which has none.
- **When.** In playback, while scrubbing and right after a jump the monitors use the proxy, at every quality. When the
  picture has been still for half a second, the original is fetched and drawn in its place, all layers at once. An original
  that is there already is used first, so that a picture stays sharp while a slider moves. The scopes measure what is
  drawn: the proxy in motion, the original at rest.
- **The same picture.** The proxy keeps the time stamps of the container: its MP4 has a multiple of the original's ticks
  per second. Only where the picture starts later than the sound can they differ, by less than 10 µs, because an MP4
  counts the time before its start in larger steps; `TIME_TOLERANCE` is sixty times that. So `VideoStream` finds the same
  picture for a source time in both, also with a variable frame rate or a file that starts late. The pictures go through
  the preview's compositor, which turns them upright and makes pixels square, and through the exporter's colour
  conversion. The frame source then says that they have the size of the original (`OpenMedia.standsFor`), so nothing moves
  when the two change places. Without a graphics card Chrome makes strong blues up to 6 levels too dark each time that it
  converts a picture, and with a proxy that is twice.
- What cannot be the same gets no proxy: transparency, pictures that change size, damaged files.
- **Codec.** H.264, else VP8, else VP9: the first that this browser can encode and decode. Chrome encodes H.264 at 260
  pictures per second in this size. Firefox on Linux says that it can but fails, and makes 120 pictures of VP8. AV1 is too
  slow there. The number of packets is compared with the number of pictures, because encoders for real time may leave some out;
  then it is done again without haste.
- **Making.** `proxy.worker.ts` decodes, draws, encodes and writes. A Web Lock lets one tab at a time do that. It waits
  while a player, recorder, exporter or bundle in any tab has claimed priority (`src/core/priority.ts`), and while pictures
  are being searched, and goes on after a second of calm. The worker looks for claims itself, next to the page: the timers of
  a page that has been hidden for five minutes run once a minute, and it went on for most of a minute while another tab
  played.
- **Whole and right, or not at all.** If the graphics card fails, pictures drawn since then may be black, also when the
  browser has given the context back by the time that the next one is drawn. So the film is begun again, three times at
  most. A finished proxy counts only if this browser can read it, else the next codec has its turn: Chrome's H.264 of a
  picture of 128 × 96 or less has a level that its own decoder refuses.
- **Storage.** `proxies/` in OPFS has a video and a note for each asset. The note is written last, with the size, the date
  and a digest of three samples of the original. A video without a note was cut short, and is deleted ten seconds after the next
  start; one with a note that does not fit the asset's file is deleted when that file is attached. The document knows
  nothing of proxies, and the switch in the View menu belongs to the browser. Other tabs hear of changes over a
  `BroadcastChannel`.
- **Heavy** is measured: the worker decodes up to 160 pictures of each new file of 720p or more, for half a second at most.
  The file is heavy if playing takes more than 0.3 of the decoder's time, or decoding from a key frame to a picture more
  than 0.4 s on average. Telephone films in 1080p stay below both.

### What happens to subtitles when clips move

A subtitle belongs to the picture that it is shown with, so it follows the **lead track**: the lowest video track that
has clips, or without any the highest audio track that has clips.

| Operation | Subtitles |
| --- | --- |
| Ripple delete, ripple trim shorter, close a gap on the lead track | That time is taken out of them too: those inside it go, those that cross it are shortened, later ones move with the clips |
| The same on another track | Stay |
| Ripple trim longer on the lead track | Later ones move with the clips, and one that crosses the edge is shown longer |
| Insert mode, which makes room on every track | Room is made in them too; one that is on the screen there is divided |
| Freeze frame | Later ones move with the clips, and one that is on the screen there stays up over the still |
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
