//! Backup to a folder rclone can reach, by default gdrive:SeEnder.
//!
//!   <project id>/project.json, <name>.fcpxml, history/<ms>.json
//!   proxies/<asset id>.mp4
//!   originals/<asset id>/<file name>      only when the user switched it on
//!
//! One rclone daemon runs per backup, spoken to over a private unix socket, so the upload limit can change while a file
//! is on its way. Nothing from a project ever reaches a shell.
use std::{
    collections::{BTreeMap, VecDeque},
    fs,
    io::{Read, Write},
    net::{TcpStream, ToSocketAddrs},
    os::unix::{fs::DirBuilderExt, net::UnixStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Mutex, mpsc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State, ipc::Channel};

use crate::{files::{folder, plain}, proxy::dies_with_us};

type Result<T> = std::result::Result<T, String>;
fn text(e: impl std::fmt::Display) -> String { e.to_string() }

pub const STOPPED: &str = "stopped";
/// At most 1500 KB a second (rclone counts in 1024s).
pub const SLOW: &str = "1400k";
/// The game is asked this often, so an upload slows within 5 seconds of a game starting.
const ASK_EVERY: Duration = Duration::from_millis(4000);
const KEPT_HISTORY: usize = 20;
pub const GAME_URL: &str = "http://192.168.12.130:19199/mc";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub enabled: bool,
    /// The user has seen what the first run uploads and clicked.
    pub confirmed: bool,
    pub remote: String,
    pub originals: bool,
    /// Where to ask whether a game is running. Empty: never ask, never slow down.
    pub game_url: String,
}
impl Default for Settings {
    fn default() -> Self {
        Settings { enabled: false, confirmed: false, remote: "gdrive:SeEnder".into(), originals: false, game_url: GAME_URL.into() }
    }
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Original { pub asset_id: String, pub name: String, pub path: PathBuf }

/// One project as the page hands it over.
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub json: String,
    pub xml: String,
    /// Every asset with a picture or sound; its light copy goes up when there is one.
    pub assets: Vec<String>,
    /// Empty unless originals are to be backed up.
    pub originals: Vec<Original>,
    /// The other computer's version the user chose to replace.
    #[serde(default)]
    pub replace: Option<String>,
}

#[derive(Serialize, Debug, Clone)]
pub struct Conflict { pub id: String, pub name: String, pub hash: String, pub modified: String }

struct Upload { from: PathBuf, to: String, bytes: u64 }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Planned { pub files: usize, pub bytes: u64, pub conflicts: Vec<Conflict> }

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub done: usize,
    pub total: usize,
    pub bytes_per_second: u64,
    /// "game": a game is running. "unknown": nobody answered, so it stays slow. Empty: full speed.
    pub slow: String,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    /// Projects that are now the same there as here.
    pub done: Vec<String>,
    pub conflicts: Vec<Conflict>,
    pub uploaded: usize,
}

/// A stable name for a version of project.json (FNV-1a).
pub fn hash(text: &str) -> String {
    let mut h = 0xcbf2_9ce4_8422_2325u64;
    for b in text.bytes() { h = (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3); }
    format!("{h:016x}")
}

// ---- the game ---------------------------------------------------------------------------------------------------------

#[derive(PartialEq, Debug, Clone, Copy)]
pub enum Game { Playing, Free, Unknown }

/// `1`: playing. `0`: not. Anything else, or no answer in half a second: not known.
pub fn ask(url: &str) -> Game {
    fn body(url: &str) -> Option<String> {
        let rest = url.strip_prefix("http://")?;
        let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
        let address = if host.contains(':') { host.to_owned() } else { format!("{host}:80") };
        let end = Instant::now() + Duration::from_millis(500);
        let left = || end.checked_duration_since(Instant::now()).filter(|d| !d.is_zero());
        let mut stream = TcpStream::connect_timeout(&address.to_socket_addrs().ok()?.next()?, left()?).ok()?;
        stream.set_write_timeout(Some(left()?)).ok()?;
        // In one piece: a small server may answer after its first read.
        stream.write_all(format!("GET /{path} HTTP/1.0\r\nHost: {host}\r\nConnection: close\r\n\r\n").as_bytes()).ok()?;
        let mut all = Vec::new();
        let mut part = [0; 512];
        while all.len() < 4096 {
            stream.set_read_timeout(Some(left()?)).ok()?;
            match stream.read(&mut part).ok()? { 0 => break, n => all.extend_from_slice(&part[..n]) }
        }
        let all = String::from_utf8_lossy(&all);
        let (head, body) = all.split_once("\r\n\r\n")?;
        head.split_whitespace().nth(1).filter(|s| *s == "200")?;
        Some(body.trim().to_owned())
    }
    match body(url).as_deref() { Some("1") => Game::Playing, Some("0") => Game::Free, _ => Game::Unknown }
}

/// The limit that goes with the answer, and why.
fn limit_for(url: &str) -> (&'static str, &'static str) {
    if url.trim().is_empty() { return ("off", "") }
    match ask(url.trim()) { Game::Free => ("off", ""), Game::Playing => (SLOW, "game"), Game::Unknown => (SLOW, "unknown") }
}

// ---- rclone -----------------------------------------------------------------------------------------------------------

/// A private folder that goes away again.
struct Scratch(PathBuf);
impl Scratch {
    fn new() -> Result<Scratch> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(text)?.subsec_nanos();
        let dir = std::env::temp_dir().join(format!("seender-rc-{}-{}-{stamp}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        fs::DirBuilder::new().mode(0o700).create(&dir).map_err(text)?;
        Ok(Scratch(dir))
    }
}
impl Drop for Scratch { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }

struct Rclone { child: Child, scratch: Scratch }
impl Drop for Rclone {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Rclone {
    fn start(config: Option<&Path>, limit: &str) -> Result<Rclone> {
        let scratch = Scratch::new()?;
        let socket = scratch.0.join("s");
        let mut c = Command::new("rclone");
        c.args(["rcd", "--rc-no-auth", "--rc-addr"]).arg(format!("unix://{}", socket.display()));
        c.args(["--bwlimit", limit, "--retries", "1", "--low-level-retries", "2", "--contimeout", "5s", "--timeout", "60s"]);
        // Small pieces, so that Google Drive is never sent a big burst past the limit.
        c.args(["--drive-chunk-size", "1M", "--drive-upload-cutoff", "1M"]);
        if let Some(config) = config { c.env("RCLONE_CONFIG", config); }
        c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        let child = dies_with_us(&mut c).spawn().map_err(|e| format!("rclone did not start, is it installed? {e}"))?;
        let mut rclone = Rclone { child, scratch };
        for _ in 0..100 {
            if rclone.call("rc/noop", json!({})).is_ok() { return Ok(rclone) }
            if rclone.child.try_wait().map_err(text)?.is_some() { break }
            thread::sleep(Duration::from_millis(50));
        }
        Err("rclone did not start".into())
    }

    fn call(&self, method: &str, params: Value) -> Result<Value> {
        let body = params.to_string();
        let mut stream = UnixStream::connect(self.scratch.0.join("s")).map_err(text)?;
        stream.set_read_timeout(Some(Duration::from_secs(120))).map_err(text)?;
        write!(stream, "POST /{method} HTTP/1.0\r\nHost: rclone\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()).map_err(text)?;
        let mut all = Vec::new();
        stream.read_to_end(&mut all).map_err(text)?;
        let all = String::from_utf8_lossy(&all);
        let (head, body) = all.split_once("\r\n\r\n").ok_or("rclone gave no answer")?;
        let value: Value = serde_json::from_str(body).unwrap_or(Value::Null);
        if head.split_whitespace().nth(1) == Some("200") { Ok(value) }
        else { Err(value["error"].as_str().unwrap_or(body).to_owned()) }
    }

    /// Files (or folders) under `dir`. A folder that is not there is empty.
    fn list(&self, remote: &str, dir: &str, dirs: bool) -> Result<Vec<Value>> {
        let what = if dirs { "dirsOnly" } else { "filesOnly" };
        match self.call("operations/list", json!({ "fs": remote, "remote": dir, "opt": { what: true } })) {
            Ok(v) => Ok(v["list"].as_array().cloned().unwrap_or_default()),
            Err(e) if e.contains("directory not found") => Ok(Vec::new()),
            Err(e) => Err(e),
        }
    }

    fn copy(&self, from: (&str, &str), to: (&str, &str)) -> Result<()> {
        self.call("operations/copyfile", json!({ "srcFs": from.0, "srcRemote": from.1, "dstFs": to.0, "dstRemote": to.1 })).map(drop)
    }

    /// A remote file as text, and when it was changed. None when it is not there.
    fn read(&self, remote: &str, dir: &str, name: &str) -> Result<Option<(String, String)>> {
        let Some(entry) = self.list(remote, dir, false)?.into_iter().find(|f| f["Name"] == name) else { return Ok(None) };
        let local = self.scratch.0.join("read");
        let _ = fs::remove_file(&local);
        self.copy((remote, &format!("{dir}/{name}")), (&self.scratch.0.to_string_lossy(), "read"))?;
        Ok(Some((fs::read_to_string(&local).map_err(text)?, entry["ModTime"].as_str().unwrap_or_default().to_owned())))
    }

    fn write(&self, remote: &str, path: &str, content: &str) -> Result<()> {
        fs::write(self.scratch.0.join("write"), content).map_err(text)?;
        self.copy((&self.scratch.0.to_string_lossy(), "write"), (remote, path))
    }
}

// ---- the engine -------------------------------------------------------------------------------------------------------

/// Where things are. Tests make their own; the app fills it from its folders.
pub struct Engine {
    pub settings: Settings,
    /// Holds seen.json: the last version of each project.json seen at each remote.
    pub state: PathBuf,
    pub proxies: PathBuf,
    pub media: PathBuf,
    /// RCLONE_CONFIG for tests; the user's own otherwise.
    pub config: Option<PathBuf>,
}

impl Engine {
    fn remote(&self) -> &str { self.settings.remote.trim_end_matches('/') }

    fn seen_key(&self, id: &str) -> String { format!("{}|{id}", self.remote()) }

    fn seen(&self) -> BTreeMap<String, String> {
        fs::read(self.state.join("seen.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }

    fn see(&self, id: &str, hash: &str) -> Result<()> {
        let mut all = self.seen();
        all.insert(self.seen_key(id), hash.to_owned());
        fs::create_dir_all(&self.state).map_err(text)?;
        let part = self.state.join("seen.part");
        fs::write(&part, serde_json::to_vec(&all).map_err(text)?).map_err(text)?;
        fs::rename(part, self.state.join("seen.json")).map_err(text)
    }

    fn start(&self, limit: &str) -> Result<Rclone> {
        if self.remote().is_empty() { return Err("no backup folder is set".into()) }
        Rclone::start(self.config.as_deref(), limit)
    }

    /// What has to go up, and which projects somebody else has changed.
    fn survey(&self, rc: &Rclone, projects: &[Project]) -> Result<(Vec<Upload>, Vec<Conflict>, Vec<usize>)> {
        let remote = self.remote();
        let sizes = |dir: &str| -> Result<BTreeMap<String, u64>> {
            Ok(rc.list(remote, dir, false)?.iter().map(|f| (f["Name"].as_str().unwrap_or_default().to_owned(), f["Size"].as_u64().unwrap_or(0))).collect())
        };
        let proxies = sizes("proxies")?;
        let seen = self.seen();
        let (mut uploads, mut conflicts, mut changed) = (Vec::new(), Vec::new(), Vec::new());
        let mut wanted = std::collections::HashSet::new();
        for (i, p) in projects.iter().enumerate() {
            let id = plain(&p.id)?;
            let there = rc.read(remote, id, "project.json")?;
            let differs = there.as_ref().is_none_or(|(json, _)| *json != p.json);
            if differs && let Some((json, modified)) = &there {
                let theirs = hash(json);
                if seen.get(&self.seen_key(id)) != Some(&theirs) && p.replace.as_ref() != Some(&theirs) {
                    let name = serde_json::from_str::<Value>(json).ok().and_then(|v| v["name"].as_str().map(str::to_owned));
                    conflicts.push(Conflict { id: id.into(), name: name.unwrap_or_else(|| p.name.clone()), hash: theirs, modified: modified.clone() });
                    continue;
                }
            }
            for asset in &p.assets {
                let file = format!("{}.mp4", plain(asset)?);
                let from = self.proxies.join(&file);
                let Ok(meta) = fs::metadata(&from) else { continue };
                if proxies.get(&file) != Some(&meta.len()) && wanted.insert(format!("proxies/{file}")) {
                    uploads.push(Upload { from, to: format!("proxies/{file}"), bytes: meta.len() });
                }
            }
            for o in &p.originals {
                let asset = plain(&o.asset_id)?;
                let name = file_name(&o.name)?;
                // A file that is gone here cannot go up; what is there stays.
                let Ok(meta) = fs::metadata(&o.path) else { continue };
                let to = format!("originals/{asset}/{name}");
                if sizes(&format!("originals/{asset}"))?.get(name) != Some(&meta.len()) && wanted.insert(to.clone()) {
                    uploads.push(Upload { from: o.path.clone(), to, bytes: meta.len() });
                }
            }
            if differs { changed.push(i) }
        }
        Ok((uploads, conflicts, changed))
    }

    /// The dry run: what a backup would upload now.
    pub fn plan(&self, projects: &[Project]) -> Result<Planned> {
        let rc = self.start("off")?;
        let (uploads, conflicts, changed) = self.survey(&rc, projects)?;
        let text_bytes: usize = changed.iter().map(|&i| projects[i].json.len() + projects[i].xml.len()).sum();
        Ok(Planned { files: uploads.len() + 2 * changed.len(), bytes: uploads.iter().map(|u| u.bytes).sum::<u64>() + text_bytes as u64, conflicts })
    }

    /// Upload what changed. project.json goes last, so a project there is never newer than its media.
    pub fn run(&self, projects: &[Project], cancel: &AtomicBool, progress: &dyn Fn(Step)) -> Result<Outcome> {
        let (limit, slow) = limit_for(&self.settings.game_url);
        let rc = self.start(limit)?;
        let why = Mutex::new(slow);
        let (finished, done) = mpsc::channel::<()>();
        // The game is asked on a thread of its own, so nothing on the way can make the upload slow down late.
        thread::scope(|threads| {
            let (why_now, rc_now, url) = (&why, &rc, self.settings.game_url.as_str());
            threads.spawn(move || {
                let mut limit = limit;
                while done.recv_timeout(ASK_EVERY) == Err(mpsc::RecvTimeoutError::Timeout) {
                    let (now, reason) = limit_for(url);
                    if now != limit && rc_now.call("core/bwlimit", json!({ "rate": now })).is_ok() { limit = now }
                    *why_now.lock().unwrap() = reason;
                }
            });
            let outcome = self.upload(&rc, projects, cancel, &|mut step| {
                step.slow = why.lock().unwrap().to_string();
                progress(step);
            });
            drop(finished);
            outcome
        })
    }

    fn upload(&self, rc: &Rclone, projects: &[Project], cancel: &AtomicBool, progress: &dyn Fn(Step)) -> Result<Outcome> {
        let (uploads, conflicts, changed) = self.survey(rc, projects)?;
        let mut step = Step { done: 0, total: uploads.len() + 2 * changed.len(), bytes_per_second: 0, slow: String::new() };
        let stop = || if cancel.load(Ordering::SeqCst) { Err(STOPPED.to_owned()) } else { Ok(()) };
        let mut samples: VecDeque<(Instant, u64)> = VecDeque::new();
        for u in &uploads {
            stop()?;
            progress(step.clone());
            let (dir, name) = (u.from.parent().ok_or("bad file")?, u.from.file_name().ok_or("bad file")?);
            let job = rc.call("operations/copyfile", json!({
                "srcFs": dir.to_string_lossy(), "srcRemote": name.to_string_lossy(), "dstFs": self.remote(), "dstRemote": u.to, "_async": true,
            }))?["jobid"].clone();
            let mut tick = 0u32;
            loop {
                thread::sleep(Duration::from_millis(100));
                stop()?;
                let status = rc.call("job/status", json!({ "jobid": job }))?;
                if status["finished"] == true {
                    if status["success"] == true { break }
                    return Err(format!("{}: {}", u.to, status["error"].as_str().unwrap_or("the upload failed")));
                }
                tick += 1;
                if tick % 3 != 0 { continue }
                let bytes = rc.call("core/stats", json!({}))?["bytes"].as_u64().unwrap_or(0);
                samples.push_back((Instant::now(), bytes));
                while samples.len() > 2 && samples[0].0.elapsed() > Duration::from_secs(3) { samples.pop_front(); }
                if let (Some(a), Some(b)) = (samples.front(), samples.back()) && b.0 > a.0 {
                    step.bytes_per_second = (b.1.saturating_sub(a.1) as f64 / (b.0 - a.0).as_secs_f64()) as u64;
                }
                progress(step.clone());
            }
            step.done += 1;
        }
        let mut outcome = Outcome { conflicts, uploaded: step.done, ..Default::default() };
        for (i, p) in projects.iter().enumerate() {
            if outcome.conflicts.iter().any(|c| c.id == p.id) { continue }
            stop()?;
            let id = plain(&p.id)?;
            if changed.contains(&i) {
                // Looked at again: another computer may have saved while the media went up.
                let there = rc.read(self.remote(), id, "project.json")?;
                if let Some((json, modified)) = &there && *json != p.json {
                    let theirs = hash(json);
                    if self.seen().get(&self.seen_key(id)) != Some(&theirs) && p.replace.as_ref() != Some(&theirs) {
                        outcome.conflicts.push(Conflict { id: id.into(), name: p.name.clone(), hash: theirs, modified: modified.clone() });
                        continue;
                    }
                    // Theirs is being replaced by choice: kept first.
                    if p.replace.as_ref() == Some(&theirs) { self.keep(rc, id, json)?; }
                }
                // Empty: the XML exporter could not describe this project. The project itself still goes up.
                if !p.xml.is_empty() { rc.write(self.remote(), &format!("{id}/{}.fcpxml", safe_name(&p.name)), &p.xml)?; }
                rc.write(self.remote(), &format!("{id}/project.json"), &p.json)?;
                step.done += 2;
                outcome.uploaded += 2;
                progress(step.clone());
            }
            self.see(id, &hash(&p.json))?;
            outcome.done.push(id.into());
        }
        Ok(outcome)
    }

    /// Put a version into the project's history, and keep the newest 20.
    fn keep(&self, rc: &Rclone, id: &str, json: &str) -> Result<()> {
        let ms = SystemTime::now().duration_since(UNIX_EPOCH).map_err(text)?.as_millis();
        rc.write(self.remote(), &format!("{id}/history/{ms:015}.json"), json)?;
        let dir = format!("{id}/history");
        let mut names: Vec<String> = rc.list(self.remote(), &dir, false)?.iter().filter_map(|f| f["Name"].as_str().map(str::to_owned)).collect();
        names.sort();
        for old in &names[..names.len().saturating_sub(KEPT_HISTORY)] {
            rc.call("operations/deletefile", json!({ "fs": self.remote(), "remote": format!("{dir}/{old}") }))?;
        }
        Ok(())
    }

    /// The projects in the backup.
    pub fn list(&self) -> Result<Vec<Listed>> {
        let rc = self.start("off")?;
        let mut all = Vec::new();
        for dir in rc.list(self.remote(), "", true)? {
            let Some(id) = dir["Name"].as_str().filter(|n| plain(n).is_ok() && !matches!(*n, "proxies" | "originals")) else { continue };
            let Some((json, modified)) = rc.read(self.remote(), id, "project.json")? else { continue };
            let Ok(value) = serde_json::from_str::<Value>(&json) else { continue };
            all.push(Listed { id: id.into(), name: value["name"].as_str().unwrap_or(id).into(), modified });
        }
        all.sort_by(|a, b| b.modified.cmp(&a.modified));
        Ok(all)
    }

    /// Bring a project here with its light copies. `mine` is this computer's version, kept in the history there.
    /// `adopt`: it takes the place of the local project of the same id.
    pub fn fetch(&self, id: &str, mine: Option<&str>, adopt: bool) -> Result<Fetched> {
        let id = plain(id)?;
        let (limit, _) = limit_for(&self.settings.game_url);
        // Downloading is not limited, but keeping this computer's version there is an upload.
        let rc = self.start(if mine.is_some() { limit } else { "off" })?;
        let (json, _) = rc.read(self.remote(), id, "project.json")?.ok_or("that project is not in the backup any more")?;
        let value: Value = serde_json::from_str(&json).map_err(|_| "the backup of this project cannot be read")?;
        if let Some(mine) = mine { self.keep(&rc, id, mine)?; }
        let there: Vec<String> = rc.list(self.remote(), "proxies", false)?.iter().filter_map(|f| f["Name"].as_str().map(str::to_owned)).collect();
        fs::create_dir_all(&self.proxies).map_err(text)?;
        let mut fetched = Fetched { json: String::new(), proxies: 0, originals: Vec::new() };
        for asset in value["assets"].as_object().into_iter().flatten().map(|a| a.0) {
            let Ok(asset) = plain(asset) else { continue };
            let file = format!("{asset}.mp4");
            if there.contains(&file) && !self.proxies.join(&file).is_file() {
                let part = format!("{asset}.part");
                rc.copy((self.remote(), &format!("proxies/{file}")), (&self.proxies.to_string_lossy(), &part))?;
                fs::rename(self.proxies.join(part), self.proxies.join(&file)).map_err(text)?;
                fetched.proxies += 1;
            }
            for f in rc.list(self.remote(), &format!("originals/{asset}"), false)? {
                if let Some(name) = f["Name"].as_str() {
                    fetched.originals.push(Stored { asset_id: asset.into(), name: name.into(), bytes: f["Size"].as_u64().unwrap_or(0) });
                }
            }
        }
        if adopt { self.see(id, &hash(&json))?; }
        fetched.json = json;
        Ok(fetched)
    }

    /// Fetch originals into SeEnder's media folder. Returns where each one is now.
    pub fn originals(&self, wanted: &[Stored], cancel: &AtomicBool) -> Result<Vec<(String, PathBuf)>> {
        let rc = self.start("off")?;
        let mut all = Vec::new();
        for w in wanted {
            if cancel.load(Ordering::SeqCst) { return Err(STOPPED.into()) }
            let (asset, name) = (plain(&w.asset_id)?, file_name(&w.name)?);
            let dir = self.media.join(asset);
            fs::create_dir_all(&dir).map_err(text)?;
            rc.copy((self.remote(), &format!("originals/{asset}/{name}")), (&dir.to_string_lossy(), name))?;
            all.push((asset.to_owned(), dir.join(name)));
        }
        Ok(all)
    }
}

#[derive(Serialize)]
pub struct Listed { pub id: String, pub name: String, pub modified: String }
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Stored { pub asset_id: String, pub name: String, pub bytes: u64 }
#[derive(Serialize)]
pub struct Fetched { pub json: String, pub proxies: usize, pub originals: Vec<Stored> }

/// A name that stays inside its folder.
fn file_name(name: &str) -> Result<&str> {
    if name.is_empty() || name.contains('/') || name == "." || name == ".." { Err("bad file name".into()) } else { Ok(name) }
}

fn safe_name(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c == '/' || c == '\\' || c.is_control() { '-' } else { c }).take(80).collect();
    let clean = clean.trim().trim_matches('.').to_owned();
    if clean.is_empty() { "project".into() } else { clean }
}

/// The reason in words a person can act on. "offline: " in front: try again when the internet is back.
fn explain(e: String) -> String {
    const NETWORK: &[&str] = &["no such host", "network is unreachable", "connection refused", "i/o timeout", "dial tcp", "connection reset",
        "temporary failure", "timeout awaiting", "no route to host", "context deadline exceeded", "tls handshake"];
    let lower = e.to_lowercase();
    if NETWORK.iter().any(|n| lower.contains(n)) { format!("offline: {e}") } else { e }
}

// ---- commands ---------------------------------------------------------------------------------------------------------

/// One backup at a time, and a way to stop it.
#[derive(Default)]
pub struct Backups { busy: Mutex<()>, cancel: AtomicBool }

fn settings(app: &AppHandle) -> Result<Settings> {
    let file = folder(app, "backup")?.join("settings.json");
    Ok(fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default())
}

fn engine(app: &AppHandle) -> Result<Engine> {
    let mut settings = settings(app)?;
    if let Ok(remote) = std::env::var("SEENDER_BACKUP_REMOTE") && !remote.is_empty() { settings.remote = remote }
    Ok(Engine { settings, state: folder(app, "backup")?, proxies: folder(app, "proxies")?, media: folder(app, "media")?, config: None })
}

/// Originals are only read from files the page was allowed to open.
fn allowed(app: &AppHandle, projects: &[Project]) -> Result<()> {
    let scope = app.asset_protocol_scope();
    match projects.iter().flat_map(|p| &p.originals).find(|o| o.path.is_file() && !scope.is_allowed(&o.path)) {
        Some(o) => Err(format!("SeEnder was not allowed to read {}", o.name)),
        None => Ok(()),
    }
}

#[tauri::command(async)]
pub fn backup_settings(app: AppHandle) -> Result<Value> {
    let effective = engine(&app)?.settings;
    let mut value = serde_json::to_value(settings(&app)?).map_err(text)?;
    value["effectiveRemote"] = effective.remote.into();
    Ok(value)
}

#[tauri::command(async)]
pub fn backup_save_settings(app: AppHandle, settings: Settings) -> Result<()> {
    let dir = folder(&app, "backup")?;
    let part = dir.join("settings.part");
    fs::write(&part, serde_json::to_vec(&settings).map_err(text)?).map_err(text)?;
    fs::rename(part, dir.join("settings.json")).map_err(text)
}

#[tauri::command(async)]
pub fn backup_plan(app: AppHandle, projects: Vec<Project>) -> Result<Planned> {
    allowed(&app, &projects)?;
    engine(&app)?.plan(&projects).map_err(explain)
}

#[tauri::command(async)]
pub fn backup_run(app: AppHandle, backups: State<Backups>, projects: Vec<Project>, progress: Channel<Step>) -> Result<Outcome> {
    allowed(&app, &projects)?;
    let _one = backups.busy.try_lock().map_err(|_| "a backup is already running".to_string())?;
    backups.cancel.store(false, Ordering::SeqCst);
    let engine = engine(&app)?;
    if !engine.settings.enabled || !engine.settings.confirmed { return Err("backup is off".into()) }
    engine.run(&projects, &backups.cancel, &|s| { let _ = progress.send(s); }).map_err(explain)
}

#[tauri::command(async)]
pub fn backup_stop(backups: State<Backups>) { backups.cancel.store(true, Ordering::SeqCst); }

#[tauri::command(async)]
pub fn backup_list(app: AppHandle) -> Result<Vec<Listed>> { engine(&app)?.list().map_err(explain) }

#[tauri::command(async)]
pub fn backup_fetch(app: AppHandle, id: String, mine: Option<String>, adopt: bool) -> Result<Fetched> {
    engine(&app)?.fetch(&id, mine.as_deref(), adopt).map_err(explain)
}

#[tauri::command(async)]
pub fn backup_originals(app: AppHandle, backups: State<Backups>, wanted: Vec<Stored>) -> Result<Vec<(String, PathBuf)>> {
    backups.cancel.store(false, Ordering::SeqCst);
    engine(&app)?.originals(&wanted, &backups.cancel).map_err(explain)
}

#[cfg(test)]
mod tests;
