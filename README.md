# vidr editor

[![CI](https://github.com/annejan/web-video-editor/actions/workflows/ci.yml/badge.svg)](https://github.com/annejan/web-video-editor/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/annejan/web-video-editor)](https://github.com/annejan/web-video-editor/releases)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

A multi-track video editor in the spirit of [Kdenlive](https://kdenlive.org/) that runs completely in your browser.
There is no server behind it: your files never leave your computer.

**Use it at <https://vidr.nl/editor/>.** The [changelog](CHANGELOG.md) says what is new.

![The editor, with a bin, clip properties, two monitors, scopes and a timeline with subtitles, a title, video and sound](docs/screenshot.png)

## What it does

- **Timeline:** any number of video and audio tracks, snapping, linked picture and sound, trim, ripple, slip, razor and
  spacer tools, markers, and undo.
- **Time:** clips at 5% to 2000% of their speed, forwards or backwards with their sound, and freeze frames.
- **Picture:** position, scale, rotation and opacity with keyframes, blend modes, titles, colour clips, 15 effects such as
  colour correction, blur and chroma key, and 10 transitions.
- **Colour:** curves for all channels together and for red, green and blue; lift, gamma and gain per channel; look-up tables
  (LUTs) from `.cube` files; and scopes for the project monitor: waveform, RGB parade, vectorscope and histogram.
- **Subtitles:** a track of their own with one look, a list to work through them quickly with a warning for text that is
  too fast to read, and import and export of SRT and WebVTT. They go into the picture, a file beside the video, or a
  track in a WebM file. Any script works, from right to left too.
- **Sound:** volume and pan with keyframes, fades, equaliser, filters and compressor, waveforms and level meters. A clip
  at another speed keeps its pitch, unless you switch that off.
- **Loudness:** measured after ITU-R BS.1770-4 and EBU R 128. Normalise clips to −14, −16 or −23 LUFS or by their peaks, or
  the whole mix when you export. Auto duck lowers music where somebody speaks on another track, with ordinary keyframes.
- **Proxies:** small copies of heavy videos, made in your browser and kept there, so that 4K, layers and clips played
  backwards run smoothly in the preview. The export always uses the originals.
- **Voice-over:** record a microphone on to an audio track while the project plays, with a count-in and a level meter. The
  recording is a lossless WAV that is stored as you speak, so most of it survives a crash of the tab.
- **Import:** MP4, MOV, WebM, MKV, MP3, WAV, Ogg, FLAC and the usual picture formats, as far as your browser can decode them.
- **Export:** MP4, WebM, MOV, MKV or sound only, encoded in your browser and written straight to a file. MP4 and MOV have AAC
  sound in every browser: the editor brings its own encoder for browsers without one.
- **Projects:** saved in the browser as you work, to a small project file when you want one, or to one ZIP file with all the
  media in it, to keep or to take to another computer.

The keyboard shortcuts follow Kdenlive. You find them under Help.

## Browsers

| Browser | State |
| --- | --- |
| Chrome 159 on Linux | Tested by the test suite |
| Firefox 162 on Linux | Tested by a smaller test suite |
| Edge, Safari, Windows, macOS | Not tested |

## Known limits

- Firefox on Linux cannot encode H.264. An MP4 file made there has another picture format, which QuickTime and some
  televisions do not play, and an export in 1080p can run at a few pictures per second. It cannot decode H.265, nor
  H.264 with 10 bits or 4:2:2 colour.
- Firefox shows small VP9 video slightly off colour if it has transparency or 10 bits and does not name its colour space.
- Firefox on Linux cannot be asked how late sound is heard without the risk that it hangs. With Bluetooth headphones the
  picture may therefore run a little ahead of the sound there while you play. The export is not affected.
- Firefox has no way to list the fonts on your computer, so titles offer a list of common ones there.
- The editor's own AAC encoder, used in Chrome on Linux and in Firefox, leaves out the highest tones at low bitrates:
  above 15.5 kHz at 96 kbit/s and above 17 kHz at 128 kbit/s in stereo.
- Sound keeps its pitch from 25% to 400% of its speed; outside that range the pitch changes too. The sound right
  before and after a drum or click can be out of place, by up to 45 ms at half speed and 130 ms at 25%, and a low held
  voice by up to 40 ms at 25%; the drum or click itself is in its place. A soft drum under louder cymbals can be heard
  twice at low speeds and get lost at high ones.
- After a jump in the timeline it can take up to a second before a clip that keeps its pitch is heard.
- A clip that plays backwards needs more decoding, because video can only be decoded forwards from a key frame. If there
  are hundreds of pictures between key frames, 4K shows fewer pictures per second while you play, and so can 1080p on a
  slower or busy computer. After a jump it can take a second or two before the first picture is there. A proxy solves
  this: choose Make proxy in the menu of the file in the bin. The export has every picture, but takes longer than that of
  the same clip forwards.
- A proxy is at most 960 pixels wide or high, so the preview is less sharp while it plays or while you search. Half a second
  after it comes to rest you see the original. With a graphics card, colours differ by a few levels at most. The scopes
  measure what is shown, so while the project plays that is the proxy.
- Making a proxy takes half to two thirds of the length of the film on a fast laptop, and in Firefox one and a half times
  for 4K. It needs 6 to 16 MB of browser storage for ten seconds of a busy picture at 30 pictures per second, and eight
  times that at 240. It stops while you play, record, search or export, and while a project is saved or opened with all its
  files. You get an offer only when you import a file; for files in older projects, use the menu of the file.
- Videos with transparency, with damaged pictures, or whose picture changes size along the way get no proxy.
- A freeze frame has no sound. It moves everything after it on all tracks that are not locked, and splits the clips there.
- Subtitles have one look for all of them: bold, italic, colours and places in an .srt or .vtt file are left out, and no
  two can be on the screen at the same time. Where they overlap in a file, the earlier one is shortened.
- Subtitles as a track are only possible in WebM. mpv shows them; browsers do not show a track inside a video file. For
  other formats, put them in the picture or save an .srt file beside the video.
- Look-up tables: `.cube` files with one table, of at most 65 points along each side of a cube or 65,536 points per
  channel. All tables of a project together can have 3 million points, which is ten cubes of the largest size.
- The scopes measure single pixels of the picture, at most 480 across. With a lower preview quality they measure that
  smaller picture. They show the levels 0 to 255 of the picture, not those of a video signal.
- Everything is calculated with 8 bits per colour outside the effects, so strong curves can show steps in smooth areas.
- Recordings exist only in this browser until you save them, and a small project file does not contain them. Choose Project >
  Save with all files to keep them safe or to move a project to another computer.
- Opening a project that was saved with all its files copies these into the browser's storage, so for a moment you need the
  room twice. If that is too much, unpack the ZIP file yourself, open the project file in it, and choose Find files.
- Firefox makes such a ZIP file in its own storage first and then offers it as a download, so it needs that room too. Chrome
  and Edge write it straight to the disk. In a window without storage, such as a private one, it can have 1 GB at most.
- When another program fills the disk to the last byte, Chrome may delete everything that the editor keeps in the browser,
  and no page can prevent that. Save what matters to a file: Project > Save with all files.
- Chrome does not tell how much room the disk has. When it runs out while a project is opened, the editor stops and removes
  what it had copied; nothing else is lost.
- If you replace an older ZIP file and then cancel, the older one is gone: Chrome empties a file as soon as you agree to
  replace it.
- A voice-over is placed by what the browser says about the delay of the sound. In Chrome and Firefox on Linux it came
  within half a frame of its place. Bluetooth and some sound cards have a delay that no browser knows: set
  Timing in the recorder once for your equipment. A computer that is too busy to keep the sound going adds to it.
- The loudness of an export is measured before it is encoded. MP3, AAC and Opus can raise single peaks a little over −1 dB.
- Auto duck goes by the level of the track with the speech, and cannot tell a voice from another sound on that track. A
  second time on the same clips lowers them further: undo the first one to try another depth.
- A voice-over that is recovered after a crash is put in its place, but a difference between the clocks of the microphone
  and the loudspeakers is not taken out of it. After half an hour that can be some tenths of a second.
- A project can be open in one tab at a time. A second tab starts with a new project.
- Playback can drop pictures, and the timeline can stall for a moment in very large projects. The export is not affected.

## Development

You need Node.js 22 or later. The end-to-end tests also need ffmpeg and Google Chrome, or Firefox for
the suite of its own.

```sh
npm install
npm run dev         # http://localhost:5173/editor/
npm test            # unit tests
npm run test:e2e    # drives the real interface in Chrome and checks exports with ffprobe
npm run test:firefox  # tries the main functions in the installed Firefox, or the one that $FIREFOX names
npm run build       # makes dist/
```

Firefox gives no WebGL without a display, not even headless: on a server, put `xvfb-run -a` before its suite.

[DESIGN.md](DESIGN.md) explains how the code is organised and the rules it keeps, and [CONTRIBUTING.md](CONTRIBUTING.md)
how to send a change.

## Hosting

`dist/` is a folder of static files for the path `/editor/`. The site can send the strict policy
`Content-Security-Policy: default-src 'self'`; the end-to-end tests run under it.

```sh
scripts/deploy.sh user@host:/path/to/site/editor/ https://site/editor/
```

Each [release](https://github.com/annejan/web-video-editor/releases) also has the built files as a zip. `version.json` in the
build tells its version and commit.

## Releases

The version is kept in `package.json` only. Write the changes under "Unreleased" in the changelog, then run
`scripts/release.sh 1.2.3`. It sets the version, commits, tags and pushes; GitHub tests the tag and publishes the release.

## Licence

[MIT](LICENSE). The editor uses [Mediabunny](https://mediabunny.dev/) (MPL-2.0) and React (MIT). The
build contains their licences in `licences.txt`.
