//! Real files for the editor: picking, measuring, reading and saving. The page can only write to paths the user chose
//! in a dialog, or into SeEnder's own folder.
use std::{
    collections::HashSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
    time::Duration,
};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State, ipc::{InvokeBody, Request}};
use tauri_plugin_dialog::DialogExt;

/// Paths the page may write to.
#[derive(Default)]
pub struct Allowed(pub Mutex<HashSet<PathBuf>>);

type Result<T> = std::result::Result<T, String>;
fn text(e: impl std::fmt::Display) -> String { e.to_string() }

const MEDIA: &[&str] = &[
    "mp4", "mov", "m4v", "mkv", "webm", "avi", "mts", "mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "png", "jpg", "jpeg", "webp", "gif", "bmp",
];

#[derive(Serialize)]
pub struct MediaFile { path: PathBuf, name: String, size: u64, probe: Value }

/// Let the page read one file, and measure it with ffprobe.
fn describe(app: &AppHandle, path: &Path) -> Result<MediaFile> {
    let size = fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?.len();
    app.asset_protocol_scope().allow_file(path).map_err(text)?;
    let out = Command::new("ffprobe")
        .args(["-v", "error", "-show_streams", "-show_format", "-of", "json"]).arg(path)
        .output().map_err(|e| format!("ffprobe did not start, is ffmpeg installed? {e}"))?;
    if !out.status.success() {
        return Err(format!("{}: {}", path.display(), String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(MediaFile {
        path: path.to_owned(),
        name: path.file_name().unwrap_or_default().to_string_lossy().into_owned(),
        size,
        probe: serde_json::from_slice(&out.stdout).map_err(text)?,
    })
}

#[tauri::command(async)]
pub fn pick_media(app: AppHandle) -> Result<Vec<MediaFile>> {
    let picked = app.dialog().file().add_filter("Video, sound and pictures", MEDIA).blocking_pick_files().unwrap_or_default();
    picked.into_iter().map(|f| describe(&app, &f.into_path().map_err(text)?)).collect()
}

/// Null when the file is gone (offline media).
#[tauri::command(async)]
pub fn open_media(app: AppHandle, path: PathBuf) -> Result<Option<MediaFile>> {
    if path.is_file() { describe(&app, &path).map(Some) } else { Ok(None) }
}

#[tauri::command(async)]
pub fn save_dialog(app: AppHandle, allowed: State<Allowed>, name: String) -> Result<Option<PathBuf>> {
    let Some(file) = app.dialog().file().set_file_name(name).blocking_save_file() else { return Ok(None) };
    let path = file.into_path().map_err(text)?;
    fs::File::create(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    allowed.0.lock().unwrap().insert(path.clone());
    Ok(Some(path))
}

/// A dropped file has no path, so its bytes are copied into SeEnder's media folder.
#[tauri::command(async)]
pub fn begin_media_copy(app: AppHandle, allowed: State<Allowed>, id: String, name: String) -> Result<PathBuf> {
    let dir = folder(&app, "media")?.join(plain(&id)?);
    fs::create_dir_all(&dir).map_err(text)?;
    let path = dir.join(Path::new(&name).file_name().ok_or("the file has no name")?);
    fs::File::create(&path).map_err(text)?;
    allowed.0.lock().unwrap().insert(path.clone());
    Ok(path)
}

/// Append raw bytes. The path is in the `path` header, url-encoded.
#[tauri::command(async)]
pub fn write_chunk(allowed: State<Allowed>, request: Request) -> Result<()> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err("no bytes".into()) };
    let header = request.headers().get("path").and_then(|v| v.to_str().ok()).ok_or("no path")?;
    let path = PathBuf::from(decode(header)?);
    if !allowed.0.lock().unwrap().contains(&path) { return Err("this path was not chosen by you".into()) }
    fs::OpenOptions::new().append(true).open(&path).and_then(|mut f| f.write_all(bytes)).map_err(|e| format!("{}: {e}", path.display()))
}

fn decode(s: &str) -> Result<String> {
    let mut out = Vec::with_capacity(s.len());
    let mut bytes = s.bytes();
    while let Some(b) = bytes.next() {
        if b != b'%' { out.push(b); continue }
        let hex = [bytes.next().ok_or("bad path")?, bytes.next().ok_or("bad path")?];
        out.push(u8::from_str_radix(std::str::from_utf8(&hex).map_err(text)?, 16).map_err(text)?);
    }
    String::from_utf8(out).map_err(text)
}

pub fn folder(app: &AppHandle, name: &str) -> Result<PathBuf> {
    let dir = app.path().app_data_dir().map_err(text)?.join(name);
    fs::create_dir_all(&dir).map_err(text)?;
    Ok(dir)
}

pub fn plain(id: &str) -> Result<&str> {
    if !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') { Ok(id) } else { Err("bad id".into()) }
}

/// Written beside the old one and then swapped, so a crash never leaves half a project.
#[tauri::command(async)]
pub fn store_project(app: AppHandle, id: String, json: String) -> Result<()> {
    let path = folder(&app, "projects")?.join(format!("{}.json", plain(&id)?));
    let part = path.with_extension("part");
    fs::File::create(&part).and_then(|mut f| { f.write_all(json.as_bytes())?; f.sync_all() }).map_err(text)?;
    fs::rename(part, path).map_err(text)
}

/// Remove a project, and the copies of dropped files (and light copies) named in `media`. Files the user picked are never touched.
#[tauri::command(async)]
pub fn delete_project(app: AppHandle, id: String, media: Vec<String>) -> Result<()> {
    let path = folder(&app, "projects")?.join(format!("{}.json", plain(&id)?));
    if path.is_file() { fs::remove_file(path).map_err(text)? }
    remove_copies(&folder(&app, "media")?, &folder(&app, "proxies")?, &media)?;
    Ok(())
}

/// Delete the copies SeEnder made for these assets. Returns the bytes that came free. Nothing outside the two folders.
fn remove_copies(media: &Path, proxies: &Path, ids: &[String]) -> Result<u64> {
    let mut freed = 0;
    for asset in ids.iter().filter_map(|m| plain(m).ok()) {
        let dir = media.join(asset);
        if dir.is_dir() {
            freed += size_of(&dir);
            fs::remove_dir_all(dir).map_err(text)?
        }
        for file in [proxies.join(format!("{asset}.mp4")), proxies.join(format!("{asset}.part"))] {
            if let Ok(meta) = fs::metadata(&file) {
                fs::remove_file(file).map_err(text)?;
                freed += meta.len();
            }
        }
    }
    Ok(freed)
}

fn size_of(dir: &Path) -> u64 {
    fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum()
}

/// Which assets have a copy here that no project needs: everything not in `keep`, once it has not been touched for
/// `age`, plus the ones in `now` whatever their age.
fn leftovers(media: &Path, proxies: &Path, keep: &HashSet<String>, now: &HashSet<String>, age: Duration) -> Vec<String> {
    let old = |m: fs::Metadata| m.modified().ok().and_then(|t| t.elapsed().ok()).is_some_and(|e| e >= age);
    let mut all: Vec<String> = Vec::new();
    for (dir, is_file) in [(media, false), (proxies, true)] {
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            let id = if is_file { path.file_stem() } else { path.file_name() };
            let Some(id) = id.and_then(|n| n.to_str()).map(str::to_owned) else { continue };
            if !keep.contains(&id) && !all.contains(&id) && (now.contains(&id) || entry.metadata().is_ok_and(old)) { all.push(id) }
        }
    }
    all
}

/// Delete the copies no project uses. `keep`: every asset any project names. `removed`: taken out just now.
#[tauri::command(async)]
pub fn sweep_copies(app: AppHandle, keep: Vec<String>, removed: Vec<String>) -> Result<u64> {
    let (media, proxies) = (folder(&app, "media")?, folder(&app, "proxies")?);
    // A file another window is importing right now is not in any saved project yet.
    let all = leftovers(&media, &proxies, &keep.into_iter().collect(), &removed.into_iter().collect(), Duration::from_secs(60));
    remove_copies(&media, &proxies, &all)
}

#[derive(Serialize)]
pub struct Saved { id: String, name: String, saved: u128 }

#[tauri::command(async)]
pub fn list_projects(app: AppHandle) -> Result<Vec<Saved>> {
    let mut all = Vec::new();
    for entry in fs::read_dir(folder(&app, "projects")?).map_err(text)?.flatten() {
        let path = entry.path();
        if path.extension().is_none_or(|e| e != "json") { continue }
        let Ok(value) = fs::read(&path).map_err(text).and_then(|b| serde_json::from_slice::<Value>(&b).map_err(text)) else { continue };
        let saved = entry.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
        all.push(Saved {
            id: value["id"].as_str().unwrap_or_default().into(),
            name: value["name"].as_str().unwrap_or_default().into(),
            saved: saved.map_or(0, |d| d.as_millis()),
        });
    }
    all.sort_by_key(|s| std::cmp::Reverse(s.saved));
    Ok(all)
}

#[tauri::command(async)]
pub fn load_project(app: AppHandle, id: String) -> Result<Option<String>> {
    let path = folder(&app, "projects")?.join(format!("{}.json", plain(&id)?));
    if path.is_file() { fs::read_to_string(path).map(Some).map_err(text) } else { Ok(None) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_copies_nobody_uses_are_deleted() {
        let dir = std::env::temp_dir().join(format!("seender-sweep-{}", std::process::id()));
        let (media, proxies, picked) = (dir.join("media"), dir.join("proxies"), dir.join("picked.mp4"));
        for id in ["used", "gone", "fresh"] {
            fs::create_dir_all(media.join(id)).unwrap();
            fs::write(media.join(id).join("a.mp4"), [0; 100]).unwrap();
        }
        fs::create_dir_all(&proxies).unwrap();
        fs::write(proxies.join("used.mp4"), [0; 10]).unwrap();
        fs::write(proxies.join("gone.mp4"), [0; 10]).unwrap();
        fs::write(&picked, [0; 5]).unwrap();
        let set = |ids: &[&str]| ids.iter().map(|s| s.to_string()).collect::<HashSet<_>>();
        // Nothing is old enough, so only what was removed just now goes.
        assert_eq!(leftovers(&media, &proxies, &set(&["used"]), &set(&["gone"]), Duration::from_secs(60)), ["gone"]);
        let mut all = leftovers(&media, &proxies, &set(&["used"]), &set(&[]), Duration::ZERO);
        all.sort();
        assert_eq!(all, ["fresh", "gone"]);
        assert_eq!(remove_copies(&media, &proxies, &["gone".into(), "../x".into()]).unwrap(), 110);
        assert!(media.join("used").exists() && proxies.join("used.mp4").exists() && picked.exists() && !media.join("gone").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
