//! Light copies: a small H.264 copy of a big video, kept in SeEnder's own folder as proxies/<asset id>.mp4.
//! Every frame keeps its time, so source second 0 of the copy is source second 0 of the original.
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read},
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    thread,
};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State, ipc::Channel};

use crate::files::{Allowed, folder, plain};

type Result<T> = std::result::Result<T, String>;
fn text(e: impl std::fmt::Display) -> String { e.to_string() }

pub const CANCELLED: &str = "cancelled";
/// The longest run of frames between two key frames, so that scrubbing is quick.
const GOP: &str = "15";

/// The child dies with SeEnder, even when it is paused: nothing is left encoding or uploading behind.
pub fn dies_with_us(command: &mut Command) -> &mut Command {
    unsafe extern "C" { fn prctl(option: i32, arg: std::ffi::c_ulong, ...) -> i32; }
    const PR_SET_PDEATHSIG: i32 = 1;
    const SIGKILL: std::ffi::c_ulong = 9;
    // Safe: prctl is async-signal-safe and touches nothing of ours.
    unsafe { command.pre_exec(|| { prctl(PR_SET_PDEATHSIG, SIGKILL); Ok(()) }) }
}

fn signal(pid: u32, name: &str) {
    if pid != 0 { let _ = Command::new("kill").arg(name).arg(pid.to_string()).status(); }
}

/// One copy being made.
#[derive(Default)]
pub struct Job { cancel: AtomicBool, pid: AtomicU32 }

#[derive(Default)]
pub struct Proxies { jobs: Mutex<HashMap<String, Arc<Job>>>, paused: AtomicBool }

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Encoder { Nvenc, Vaapi, X264 }

struct Facts { seconds: f64, hdr: bool, untagged_hd: bool }

fn facts(source: &Path) -> Result<Facts> {
    let out = Command::new("ffprobe")
        .args(["-v", "error", "-show_entries", "format=duration:stream=codec_type,height,color_transfer,color_space", "-of", "json"])
        .arg(file_arg(source))
        .output().map_err(|e| format!("ffprobe did not start, is ffmpeg installed? {e}"))?;
    if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).trim().into()) }
    let probe: Value = serde_json::from_slice(&out.stdout).map_err(text)?;
    let video = probe["streams"].as_array().and_then(|s| s.iter().find(|s| s["codec_type"] == "video")).ok_or("it has no picture")?;
    Ok(Facts {
        seconds: probe["format"]["duration"].as_str().and_then(|s| s.parse().ok()).unwrap_or(0.0),
        hdr: matches!(video["color_transfer"].as_str(), Some("smpte2084" | "arib-std-b67")),
        untagged_hd: video["height"].as_u64().unwrap_or(0) >= 720 && matches!(video["color_space"].as_str(), None | Some("unknown")),
    })
}

/// Never read as an option or another protocol, whatever the file is called.
fn file_arg(path: &Path) -> std::ffi::OsString {
    let mut s = std::ffi::OsString::from("file:");
    s.push(path);
    s
}

fn command(source: &Path, part: &Path, facts: &Facts, encoder: Encoder) -> Command {
    let mut c = Command::new("ffmpeg");
    c.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-nostats", "-y", "-progress", "pipe:1"]);
    if encoder == Encoder::Vaapi { c.args(["-vaapi_device", "/dev/dri/renderD128"]); }
    c.arg("-i").arg(file_arg(source));
    // FFmpeg has already turned the picture the way the file says. The short side becomes at most 720.
    let mut filters = String::from("scale=w='if(gt(iw,ih),-2,trunc(min(720,iw)/2)*2)':h='if(gt(iw,ih),trunc(min(720,ih)/2)*2,-2)'");
    if facts.hdr {
        filters.push_str(",zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709");
    } else if facts.untagged_hd {
        // HD that does not say is BT.709; the copy may be too small for a player to guess that.
        filters.push_str(",format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709");
    } else {
        filters.push_str(",format=yuv420p");
    }
    if encoder == Encoder::Vaapi { filters.push_str(",format=nv12,hwupload"); }
    c.args(["-map", "0:V:0", "-map", "0:a:0?", "-sn", "-dn", "-vf", &filters]);
    // Each frame keeps the time it has.
    c.args(["-fps_mode", "passthrough", "-enc_time_base:v", "demux"]);
    match encoder {
        Encoder::Nvenc => c.args(["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "24", "-b:v", "0", "-forced-idr", "1"]),
        Encoder::Vaapi => c.args(["-c:v", "h264_vaapi", "-rc_mode", "CQP", "-qp", "23"]),
        Encoder::X264 => c.args(["-c:v", "libx264", "-preset", "veryfast", "-crf", "23"]),
    };
    c.args(["-g", GOP, "-bf", "0", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "-f", "mp4"]);
    c.arg(file_arg(part));
    c
}

fn run(mut c: Command, seconds: f64, job: &Job, paused: &AtomicBool, progress: &dyn Fn(f64)) -> Result<()> {
    c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = dies_with_us(&mut c).spawn().map_err(|e| format!("ffmpeg did not start, is it installed? {e}"))?;
    job.pid.store(child.id(), Ordering::SeqCst);
    if job.cancel.load(Ordering::SeqCst) { let _ = child.kill(); }
    else if paused.load(Ordering::SeqCst) { signal(child.id(), "-STOP"); }
    let mut errors = child.stderr.take().ok_or("no error pipe")?;
    let said = thread::spawn(move || { let mut s = String::new(); let _ = errors.read_to_string(&mut s); s });
    for line in BufReader::new(child.stdout.take().ok_or("no pipe")?).lines().map_while(std::result::Result::ok) {
        if let Some(us) = line.strip_prefix("out_time_us=").and_then(|v| v.parse::<f64>().ok()) && seconds > 0.0 {
            progress((us / 1e6 / seconds).clamp(0.0, 0.99));
        }
    }
    job.pid.store(0, Ordering::SeqCst);
    let status = child.wait().map_err(text)?;
    if job.cancel.load(Ordering::SeqCst) { return Err(CANCELLED.into()) }
    let said = said.join().unwrap_or_default();
    if status.success() { Ok(()) } else { Err(said.lines().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n")) }
}

/// Make `dest` from `source`, on the graphics card when it works. Written beside it and renamed when whole.
pub fn make(source: &Path, dest: &Path, encoders: &[Encoder], job: &Job, paused: &AtomicBool, progress: &dyn Fn(f64)) -> Result<Encoder> {
    let facts = facts(source)?;
    let part = dest.with_extension("part");
    let mut why = String::from("no encoder");
    for &encoder in encoders {
        match run(command(source, &part, &facts, encoder), facts.seconds, job, paused, progress) {
            Ok(()) => {
                fs::rename(&part, dest).map_err(text)?;
                progress(1.0);
                return Ok(encoder);
            }
            Err(e) => {
                let _ = fs::remove_file(&part);
                if e == CANCELLED { return Err(e) }
                why = e;
            }
        }
    }
    Err(format!("FFmpeg could not make the light copy.\n{why}"))
}

fn encoders() -> &'static [Encoder] {
    if std::env::var_os("SEENDER_NO_HARDWARE").is_some() { &[Encoder::X264] } else { &[Encoder::Nvenc, Encoder::Vaapi, Encoder::X264] }
}

pub fn path(app: &AppHandle, id: &str) -> Result<PathBuf> {
    Ok(folder(app, "proxies")?.join(format!("{}.mp4", plain(id)?)))
}

#[derive(Serialize)]
pub struct Copy { path: PathBuf, size: u64 }

/// The light copy of an asset, which the page may then read. Null when there is none.
#[tauri::command(async)]
pub fn proxy_open(app: AppHandle, id: String) -> Result<Option<Copy>> {
    let path = path(&app, &id)?;
    let Ok(meta) = fs::metadata(&path) else { return Ok(None) };
    app.asset_protocol_scope().allow_file(&path).map_err(text)?;
    Ok(Some(Copy { size: meta.len(), path }))
}

#[tauri::command(async)]
pub fn proxy_make(app: AppHandle, proxies: State<Proxies>, id: String, source: PathBuf, progress: Channel<f64>) -> Result<bool> {
    let dest = path(&app, &id)?;
    // Only a file the page was already allowed to read.
    if !app.asset_protocol_scope().is_allowed(&source) { return Err("this file was not opened".into()) }
    if !source.is_file() { return Ok(false) }
    let job = Arc::new(Job::default());
    proxies.jobs.lock().unwrap().insert(id.clone(), job.clone());
    let done = make(&source, &dest, encoders(), &job, &proxies.paused, &|f| { let _ = progress.send(f); });
    proxies.jobs.lock().unwrap().remove(&id);
    done.map(|_| true)
}

#[tauri::command(async)]
pub fn proxy_cancel(proxies: State<Proxies>, id: String) {
    if let Some(job) = proxies.jobs.lock().unwrap().get(&id) {
        job.cancel.store(true, Ordering::SeqCst);
        signal(job.pid.load(Ordering::SeqCst), "-KILL");
    }
}

/// While the film plays or is exported, the copies wait.
#[tauri::command(async)]
pub fn proxy_pause(proxies: State<Proxies>, paused: bool) {
    proxies.paused.store(paused, Ordering::SeqCst);
    for job in proxies.jobs.lock().unwrap().values() { signal(job.pid.load(Ordering::SeqCst), if paused { "-STOP" } else { "-CONT" }); }
}

/// A copy that came from somewhere else: the page writes its bytes to the returned file, then calls proxy_stored.
#[tauri::command(async)]
pub fn proxy_begin(app: AppHandle, allowed: State<Allowed>, id: String) -> Result<PathBuf> {
    let part = path(&app, &id)?.with_extension("part");
    fs::File::create(&part).map_err(text)?;
    allowed.0.lock().unwrap().insert(part.clone());
    Ok(part)
}

#[tauri::command(async)]
pub fn proxy_stored(app: AppHandle, id: String) -> Result<()> {
    let dest = path(&app, &id)?;
    fs::rename(dest.with_extension("part"), dest).map_err(text)
}

#[cfg(test)]
mod tests;
