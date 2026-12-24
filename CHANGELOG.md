# Changelog

All changes that a user can notice. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Voice-over: record a microphone on to an audio track while the project plays (Add > Voice-over, or R). With a choice of
  microphone, a count-in, a level meter, the project's sound off to prevent feedback, and a timing correction. The
  recording is lossless, is kept if the tab crashes, and can be saved to a file.
- Save recordings in the Project menu. Saving a project file reminds you that voice-overs are not in it, and a recording
  that is missing says how to get it back.
- Normalise for audio clips: to −14, −16 or −23 LUFS, or by the peaks, never above −1 dB true peak.
- The export window measures the loudness of the mix, and can normalise it.
- Auto duck: lowers music where somebody speaks on another track, by writing volume keyframes.

## [0.3.0] - 2026-12-24

### Added

- AAC sound in MP4, MOV and MKV in every browser. The editor brings its own encoder for browsers without one, such as
  Chrome on Linux and Firefox.
- A clip keeps its pitch when you change its speed, from 25% to 400%. You can switch this off for each clip. Clips in
  existing projects sound as they did.
- Firefox on Linux is now tested with every change.

### Fixed

- Firefox on Linux: the page could freeze at the start of playback.
- Firefox: transparent video covered everything below it, and some video without colour information had wrong colours.
- Playback stayed silent until the next start if the sound device took more than half a second to wake up. The sound now
  joins in as soon as the device is ready.
- Clips from WebM and MKV files could click where they were split.
- A clip that starts just after a damaged part of a file could begin with silence.

## [0.2.0] - 2026-12-24

### Added

- The version is shown under Help > About, with links to this list, the source of exactly that version, and the licences of
  the libraries. Project files say which version saved them.
- The editor can be installed as an app from the browser's menu.

## [0.1.0] - 2026-12-24

The first public version.

### Added

- Timeline with any number of video and audio tracks: move, trim, ripple, slip, razor and spacer tools, snapping, linked
  picture and sound, markers and undo.
- Position, scale, rotation and opacity with keyframes, blend modes, titles, colour clips, 13 picture effects and
  10 transitions.
- Volume and pan with keyframes, fades, four sound effects, waveforms and level meters.
- Import of the video, sound and picture files that the browser can decode.
- Export to MP4, WebM, MOV, MKV or sound only.
- Projects are saved in the browser, and to a file on request.

[Unreleased]: https://github.com/annejan/web-video-editor/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/annejan/web-video-editor/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/annejan/web-video-editor/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/annejan/web-video-editor/releases/tag/v0.1.0
