<img src="assets/icon.svg" alt="" width="72" height="72">

# SeEnder

A video editor with a magnetic timeline, in the style of Final Cut Pro. It runs in the browser with nothing to install, and as an app on Linux.

**Open the editor: https://hi-konduit.github.io/SeEnder/**

It works in Chromium and Chrome. Safari, Firefox and real Final Cut Pro have not been tested yet.

## What it does

- **Magnetic timeline.** Clips close up when you delete, trim or move one. Titles, sound and extra pictures hang on the clip they belong to and travel with it.
- **Your files stay on your computer.** The browser version copies media into the browser's private storage. Nothing is uploaded unless you share a project or switch on backup.
- **Final Cut Pro XML.** Opens and writes `.fcpxml` 1.11.
- **A retention score.** A bar beside the viewer, like a chess engine's, estimates whether people keep watching, and marks clips `!!`, `!`, `?!` or `??`. It is a rule of thumb from pacing, motion, sound and text, not a measurement of real viewers. An optional AI critique uses your own key and is never called unless you press the button.
- **Ender.** The assistant beside the viewer finds weak clips and dead air, tries real edits and offers the best one with a Fix button. It works offline. You can add your own AI model with your own key; it is only asked when you press the button.
- **Work together.** Share a link and edit one project at the same time, with cursors and names. You run the small server yourself: see [`server/`](server/README.md). The web address above is only the editor, so type your own server's address under **Share**.
- **Light copies.** Videos above 720p get a small copy in the background, so 4K scrubs smoothly. Export uses the originals.
- **Backup.** The Linux app can copy projects and light copies to Google Drive through `rclone`. It is off until you switch it on.
- **Export.** MP4 or WebM in the browser. The Linux app uses FFmpeg. Presets, one of them under 10 MB; the file size before you start and the time left while it works.
- **Small helpers.** Save the frame on screen as a picture, hear only some clips (solo), and undo that says what it takes back.

## Run it on your computer

You need [Node.js](https://nodejs.org) 22.12 or newer.

```sh
git clone https://github.com/hi-konduit/SeEnder.git
cd SeEnder
npm install
npm run dev          # the web editor at http://localhost:5199
npm run build        # a static site in dist/, works under any path
```

The Linux app also needs Rust, FFmpeg and webkit2gtk-4.1 (on Arch and CachyOS: `sudo pacman -S rust ffmpeg webkit2gtk-4.1`).

```sh
npx tauri dev
```

The live web editor is the `dist/` folder, published from the `gh-pages` branch.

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
| Shift+F | Save the frame under the playhead as a picture |
| Alt+S | Solo: hear only the selected clips |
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
| Shift+Z, Ctrl/Cmd + and − | Fit the timeline; zoom around the playhead (also Ctrl/Cmd + wheel, or a pinch) |
| Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z | Undo, redo |
| Ctrl/Cmd+A, Escape | Select everything, nothing |
| ? | Show all of these in the editor |

## Tests

```sh
npm test             # the model, the grader, sound, picture and XML
npm run test:e2e     # the whole editor in Chromium, at three widths; needs ffmpeg
node tests/e2e/ender.mjs            # the assistant, with real footage
node tests/e2e/full.mjs build         # a whole film with your own footage folder (SEENDER_PACK); the other stages are at the top of the file
node tests/multiplayer/run.mjs      # three browsers in one shared project
node tests/desktop/light-and-backup.mjs  # light copies and backup in the Linux app, against a pretend Drive
node tests/e2e/perf.mjs            # how smooth the timeline is with 50 clips, and whether it keeps memory; see the top of the file
node tests/e2e/export-speed.mjs    # how fast the web export is; see the top of the file
node tests/desktop/run.mjs  # the real Linux app, driven by WebKitWebDriver; see the top of the file
node tests/qa/haiku.mjs          # testers that are language models, or random mouse and keys (monkey-1); see the top of the file
```

`SEENDER_ONLY=desktop,looks` runs only those parts of `tests/e2e/run.mjs`; the names are at the end of the file.

Apple's FCPXML rules are Apple's to share, so they are not in this repository. Put `FCPXMLv1_11.dtd` in `tests/fixtures/` to have the tests check against them.

## License

[MIT](LICENSE)

The interface font is Google Sans Flex, under the [SIL Open Font License](src/ui/fonts/OFL.txt). The icons in `src/ui/icons.tsx` are from Material Symbols, under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0); the magnet is our own.
