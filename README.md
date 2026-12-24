# vidr editor

A multi-track video editor in the spirit of [Kdenlive](https://kdenlive.org/) that runs completely in your browser.
There is no server behind it: your files never leave your computer.

It is made to be hosted at <https://vidr.nl/editor/>.

![The editor, with a bin, clip properties, two monitors and a timeline with video, title and audio tracks](docs/screenshot.png)

## What it does

- **Timeline:** any number of video and audio tracks, snapping, linked picture and sound, trim, ripple, slip, razor and
  spacer tools, markers, and undo.
- **Picture:** position, scale, rotation and opacity with keyframes, blend modes, titles, colour clips, 13 effects such as
  colour correction, blur and chroma key, and 10 transitions.
- **Sound:** volume and pan with keyframes, fades, equaliser, filters and compressor, waveforms and level meters. A clip
  at another speed keeps its pitch, unless you switch that off.
- **Import:** MP4, MOV, WebM, MKV, MP3, WAV, Ogg, FLAC and the usual picture formats, as far as your browser can decode them.
- **Export:** MP4, WebM, MOV, MKV or sound only, encoded by your browser and written straight to a file.
- **Projects:** saved in the browser as you work, and to a small project file when you want one.

The keyboard shortcuts follow Kdenlive. You find them under Help.

## Browsers

| Browser | State |
| --- | --- |
| Chrome 159 on Linux | Tested by the test suite |
| Firefox 162 on Linux | Tried by hand; the main functions work |
| Edge, Safari, Windows, macOS | Not tested |

## Known limits

- Chrome on Linux cannot encode AAC. An MP4 file made there has Opus sound, which QuickTime and some televisions do not play.
- Sound keeps its pitch from 25% to 400% of its speed; outside that range the pitch changes too. The sound right
  before and after a drum or click can be out of place, by up to 45 ms at half speed and 130 ms at 25%, and a low held
  voice by up to 40 ms at 25%; the drum or click itself is in its place. A soft drum under louder cymbals can be heard
  twice at low speeds and get lost at high ones.
- After a jump in the timeline it can take up to a second before a clip that keeps its pitch is heard.
- A project can be open in one tab at a time. A second tab starts with a new project.
- Playback can drop pictures, and the timeline can stall for a moment in very large projects. The export is not affected.

## Development

You need Node.js 22 or later. The end-to-end tests also need Google Chrome and ffmpeg.

```sh
npm install
npm run dev         # http://localhost:5173/editor/
npm test            # unit tests
npm run test:e2e    # drives the real interface in Chrome and checks exports with ffprobe
npm run build       # makes dist/
```

[DESIGN.md](DESIGN.md) explains how the code is organised and the rules it keeps.

## Hosting

`dist/` is a folder of static files for the path `/editor/`. The site can send the strict policy
`Content-Security-Policy: default-src 'self'`; the end-to-end tests run under it.

```sh
scripts/deploy.sh user@host:/path/to/site/editor/
```

## Licence

[MIT](LICENSE). The editor uses [Mediabunny](https://mediabunny.dev/) (MPL-2.0) and React (MIT).
