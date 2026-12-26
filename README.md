# SeEnder

A video editor with a magnetic timeline, in the style of Final Cut Pro. It runs in the browser with nothing to install, and as an app on Linux.

- **Magnetic timeline.** Clips close up when you delete, trim or move one. Titles, sound and extra pictures hang on the clip they belong to and travel with it.
- **Your files stay on your computer.** The browser version copies media into the browser's private storage. Nothing is uploaded unless you share a project or switch on backup.
- **Final Cut Pro XML.** Opens and writes `.fcpxml` 1.11.
- **A retention score.** A bar beside the viewer, like a chess engine's, estimates whether people keep watching, and marks clips `!!`, `!`, `?!` or `??`. It is a rule of thumb from pacing, motion, sound and text, not a measurement of real viewers. An optional AI critique uses your own key and is never called unless you press the button.
- **Ender.** The assistant beside the viewer finds weak clips and dead air, tries real edits and offers the best one with a Fix button. It works offline. You can add your own AI model with your own key; it is only asked when you press the button.
- **Work together.** Share a link and edit one project at the same time, with cursors and names. You run the small server yourself: see `server/`.
- **Light copies.** Videos above 720p get a small copy in the background, so 4K scrubs smoothly. Export uses the originals.
- **Backup.** The Linux app can copy projects and light copies to Google Drive through `rclone`. It is off until you switch it on.
- **Export.** MP4 or WebM in the browser. The Linux app uses FFmpeg.

## Run it

```sh
npm install
npm run dev          # http://localhost:5199
npm run build        # a static site in dist/
npx tauri dev        # the Linux app; needs Rust, FFmpeg and webkit2gtk-4.1
```

## Keys

| Key | Does |
| --- | --- |
| Space, J K L | Play and stop; backwards, stop, forwards (press again to go faster) |
| ← → , Shift for 10 | One frame |
| ↑ ↓ | Previous or next cut |
| E W Q | Append, insert, connect the selected media |
| I O | Mark the start and end on a thumbnail in the browser |
| A T B | Select, trim, blade |
| Trim tool: drag a cut / drag a clip | Roll the cut; slip what the clip shows |
| Ctrl/Cmd+C, X, V, D | Copy, cut, paste into the storyline, duplicate |
| Alt/Option+V | Paste as connected clips |
| Ctrl/Cmd+R | Speed menu |
| Shift+H | Hold the frame under the playhead for 2 seconds |
| Alt/Option+G, Shift+Ctrl/Cmd+G | New compound clip; break it apart |
| V | Disable or enable the selected clips |
| Alt/Option-click the volume line | Add a volume keyframe |
| Backspace on a clicked keyframe | Delete the keyframe |
| Right-click a clip | Menu with the common edits |
| Ctrl/Cmd+B | Cut at the playhead |
| Backspace, Shift+Backspace | Delete and close up; delete and leave a gap |
| Alt/Option+T | Cross dissolve after the selected clip |
| , . (Shift for 10) | Nudge the connected clip, or the chosen trim, roll or slip |
| N, M | Snapping; marker |
| Shift+Z, Ctrl/Cmd + and − | Fit the timeline; zoom |
| Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z | Undo, redo |

## Tests

```sh
npm test             # the model, the grader, sound, picture and XML
npm run test:e2e     # the whole editor in Chromium, at three widths; needs ffmpeg
node tests/e2e/ender.mjs            # the assistant, with real footage
node tests/e2e/full.mjs build         # a whole film with your own footage folder (SEENDER_PACK); the other stages are at the top of the file
node tests/multiplayer/run.mjs      # three browsers in one shared project
node tests/desktop/light-and-backup.mjs  # light copies and backup in the Linux app, against a pretend Drive
node tests/desktop/run.mjs  # the real Linux app, driven by WebKitWebDriver; see the top of the file
```

`SEENDER_ONLY=desktop,looks` runs only those parts of `tests/e2e/run.mjs`; the names are at the end of the file.

Apple's FCPXML rules are Apple's to share, so they are not in this repository. Put `FCPXMLv1_11.dtd` in `tests/fixtures/` to have the tests check against them.
