# Changelog

All changes that a user can notice. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.5.0] - 2026-12-24

### Added

- Proxies: small copies of heavy videos for the preview. Clips in 4K, several layers, and clips played backwards run smoothly
  with them, and a jump shows its picture at once. Choose Make proxy in the menu of a file in the bin, also for several
  files together. The bin shows the progress, with a button to stop, and marks the files that have one.
- When a file that you import is heavy for your computer, the editor offers to make a proxy, and says how much storage it
  takes. It makes none without your answer.
- View > Preview with proxies switches them all off and on. At rest you always see the original, and the export and freeze
  frames in it never use a proxy.
- Save with all files, in the Project menu: one file with the project and its media, voice-overs too, to keep or to open on
  another computer. It is an ordinary ZIP file with your original files in it, unchanged. Choose between all files in the bin
  and only those on the timeline. The editor tells first which files are missing or were changed.
- Open from file and dropping on the window take such a file, also when somebody has unpacked it and packed it again. What
  this browser has already is never replaced.

### Changed

- When a project with voice-overs is saved to a small project file, the reminder now offers to save it with all files.

### Fixed

- When the disk became full during an import or an export, Chrome could delete everything that the editor keeps in the
  browser: projects, voice-overs and copies of files. The editor now writes in a way that does not cause this.
- The same could happen after a voice-over that filled the disk, or when copies of imported files left hardly any room. The
  editor now leaves some megabytes free.
- Ten seconds after the start the editor deletes stored files that no project uses. Files that came in at that very moment
  could be deleted as well, and were missing after a reload. What was just imported or recorded now stays.
- When a project is deleted, the storage that its files take is free at once, not only after the next start.
- Chrome refused to keep a copy of a file above 10 GB, even with enough room.
- In Firefox with a slow disk, work in the background could stop without a message, such as storing a voice-over.

## [0.4.1] - 2026-12-24

### Fixed

- A voice-over made on a full disk could come back twice after a reload, once as a missing file.

## [0.4.0] - 2026-12-24

### Added

- Clips can play backwards, picture and sound, at any speed: press Shift+B, choose Reverse in the Edit menu or the clip's
  own menu, or use the switch beside the speed. Files with few key frames work too.
- Freeze frame: press Shift+F to hold the picture at the playhead for two seconds, or any other length. The clip's own
  menu can also hold its first or last picture, to make a clip last longer than its file.
- Subtitles, on a track above the others. Add one at the playhead with Shift+S or by double-clicking the track, type the
  text in place, and move, trim, split and join them. They follow the picture when you ripple, insert or make space.
- A list of all subtitles with their times and text, with a warning for those that are too fast to read.
- Import of .srt and .vtt files, by the Subtitles menu, the bin or by dropping them on the window, and export to both.
- Export with the subtitles in the picture, as a track in a WebM file, or without them, and an .srt file beside the video.
- Scopes for the project monitor: waveform, RGB parade, vectorscope with the line for skin, and histogram. Open them with
  the button in the monitor or with View > Scopes. They follow the picture while it plays.
- Look-up tables: the new effect "Look-up table (LUT)" takes `.cube` files, with a slider for its strength. The table is
  saved in the project, so it is there on another computer too.
- Curves: a new effect with a curve for all channels together and one each for red, green and blue.
- Lift, gamma and gain can be set for red, green and blue apart. Existing projects look the same.
- Voice-over: record a microphone on to an audio track while the project plays (Add > Voice-over, or R). With a choice of
  microphone, a count-in, a level meter, the project's sound off to prevent feedback, and a timing correction. The
  recording is lossless, is kept if the tab crashes, and can be saved to a file.
- Save recordings in the Project menu. Saving a project file reminds you that voice-overs are not in it, and a recording
  that is missing says how to get it back.
- Normalise for audio clips: to −14, −16 or −23 LUFS, or by the peaks, never above −1 dB true peak.
- The export window measures the loudness of the mix, and can normalise it.
- Auto duck: lowers music where somebody speaks on another track, by writing volume keyframes.

### Changed

- Playing the project backwards with J is smoother for files with few key frames.

### Fixed

- Pressing play about five seconds after stopping could leave the playhead stuck.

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

[Unreleased]: https://github.com/annejan/web-video-editor/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/annejan/web-video-editor/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/annejan/web-video-editor/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/annejan/web-video-editor/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/annejan/web-video-editor/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/annejan/web-video-editor/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/annejan/web-video-editor/releases/tag/v0.1.0
