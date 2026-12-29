//! Renders a render plan (src/platform/render-plan.ts) with FFmpeg, straight from the original files.
//!
//! One FFmpeg process encodes the whole film and reads raw frames from a pipe. The frames come from one short FFmpeg
//! process per segment (a run of frames with the same things on screen), so that however many clips there are, only the
//! files on screen are open. The sound is mixed first, a stretch at a time, into one raw file.
use std::{
    collections::HashMap,
    fmt::Write as _,
    fs,
    io::{BufRead, BufReader},
    os::{fd::OwnedFd, unix::fs::DirBuilderExt},
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, State, ipc::{Channel, InvokeBody, Request}};
use tauri_plugin_dialog::DialogExt;

use crate::files::Allowed;

type Result<T> = std::result::Result<T, String>;
fn text(e: impl std::fmt::Display) -> String { e.to_string() }

const RATE: u64 = 48_000;
const CANCELLED: &str = "Export cancelled";
/// Sounds mixed by one process, and the longest stretch it mixes.
const SOUNDS_AT_ONCE: usize = 24;
const LONGEST_STRETCH: u64 = 60 * RATE;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub format: String,
    pub width: u32,
    pub height: u32,
    #[serde(rename = "box")]
    pub frame: Frame,
    pub fps: Fps,
    pub frames: u64,
    pub video_bitrate: u64,
    pub audio_bitrate: u64,
    /// Stop once the file is larger than this.
    pub max_bytes: Option<u64>,
    pub files: Vec<Input>,
    /// .cube files, one for each different colour setting.
    #[serde(default)]
    pub luts: Vec<String>,
    pub segments: Vec<Segment>,
    pub sounds: Vec<Sound>,
}
#[derive(Deserialize)]
pub struct Frame { pub width: u32, pub height: u32, pub x: u32, pub y: u32 }
#[derive(Deserialize, Clone, Copy)]
pub struct Fps { pub num: u64, pub den: u64 }
#[derive(Deserialize)]
pub struct Input { pub path: PathBuf, pub name: String }
#[derive(Deserialize)]
pub struct Segment { pub frames: u64, pub layers: Vec<Layer> }
#[derive(Deserialize, Clone)]
pub struct Layer {
    pub kind: String,
    pub input: usize,
    pub seconds: f64,
    /// Seconds of the source per second of the film: below 0 backwards, 0 a held frame.
    #[serde(default = "one")]
    pub rate: f64,
    pub limit: f64,
    pub alpha: Vec<f64>,
    pub group: Option<String>,
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub rotation: f64,
    /// x, y, scale and rotation for every frame, when they are animated.
    #[serde(default)]
    pub moves: Vec<[f64; 4]>,
    /// The largest scale the clip ever has.
    #[serde(default = "one")]
    pub zoom: f64,
    pub lut: Option<usize>,
    /// What is inside a compound.
    #[serde(default)]
    pub inner: Vec<Layer>,
}
fn one() -> f64 { 1.0 }
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Sound {
    pub file: usize,
    pub from: f64,
    pub to: f64,
    pub source: f64,
    pub level: f64,
    pub fade_in: [f64; 2],
    pub fade_out: [f64; 2],
    pub cross_in: [f64; 2],
    pub cross_out: [f64; 2],
    #[serde(default)]
    pub keys: Vec<Key>,
    /// Seconds of file per second of film, below 0 backwards.
    pub rate: Option<f64>,
    #[serde(default)]
    pub keep_pitch: bool,
    /// Biquad sections b0 b1 b2 a1 a2, run one after another.
    #[serde(default)]
    pub eq: Vec<[f64; 5]>,
    /// Envelopes on top of its own.
    #[serde(default)]
    pub outer: Vec<Envelope>,
}
/// A volume keyframe: seconds on the timeline, dB, and the way to the next one.
#[derive(Deserialize)]
pub struct Key { pub at: f64, pub value: f64, pub ease: String }
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Envelope {
    pub level: f64,
    #[serde(default)]
    pub keys: Vec<Key>,
    pub fade_in: [f64; 2],
    pub fade_out: [f64; 2],
    pub cross_in: [f64; 2],
    pub cross_out: [f64; 2],
}

/// What FFmpeg needs to know about a file beyond the plan.
#[derive(Default, Clone)]
pub struct Facts {
    /// The file's own timestamp of source second 0.
    origin: f64,
    /// HD video that does not say which colours it uses is taken as BT.709.
    assume_709: bool,
    channels: u32,
}

fn facts(path: &Path) -> Result<Facts> {
    let out = Command::new("ffprobe")
        .args(["-v", "error", "-show_entries", "format=start_time:stream=codec_type,height,color_space,channels", "-of", "json"])
        .arg(file_arg(path))
        .output().map_err(|e| format!("ffprobe did not start, is ffmpeg installed? {e}"))?;
    if !out.status.success() {
        return Err(format!("{}: {}", path.display(), String::from_utf8_lossy(&out.stderr).trim()));
    }
    let probe: Value = serde_json::from_slice(&out.stdout).map_err(text)?;
    let streams = probe["streams"].as_array().cloned().unwrap_or_default();
    let of = |kind: &str| streams.iter().find(|s| s["codec_type"] == kind);
    let video = of("video");
    Ok(Facts {
        origin: probe["format"]["start_time"].as_str().and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0).max(0.0),
        assume_709: video.is_some_and(|v| {
            v["height"].as_u64().unwrap_or(0) >= 720 && matches!(v["color_space"].as_str(), None | Some("unknown"))
        }),
        channels: of("audio").and_then(|a| a["channels"].as_u64()).unwrap_or(2) as u32,
    })
}

/// Never read as an option or another protocol, whatever the file is called.
fn file_arg(path: &Path) -> std::ffi::OsString {
    let mut s = std::ffi::OsString::from("file:");
    s.push(path);
    s
}

fn ffmpeg() -> Command {
    let mut c = Command::new("ffmpeg");
    c.args(["-hide_banner", "-loglevel", "error", "-y"]);
    c
}

// ---- picture ---------------------------------------------------------------------------------------------------------

/// Inputs, filter graph and command files of one segment.
struct Graph { inputs: Vec<std::ffi::OsString>, filters: String, commands: Vec<(String, String)> }

/// A number that may change from frame to frame, as an FFmpeg expression of `on`, which counts frames from 1.
/// Halved again and again, so that a long one is neither slow to work out nor deep to read.
fn table(values: &[f64], first: usize) -> String {
    if values.iter().all(|&v| v == values[0]) { return format!("{:.6}", values[0]) }
    let half = values.len() / 2;
    format!("if(lt(on,{}),{},{})", first + half + 1, table(&values[..half], first), table(&values[half..], first + half))
}

/// The corners of the perspective filter for a picture that sits in the middle of a canvas and is to be sized, turned and
/// centred on (x, y). The filter maps the corners of pixels' indices, not of pixels, hence the halves.
fn corners(moves: &[[f64; 4]], zoom: f64) -> String {
    let (mut tx, mut ty, mut a, mut b) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for &[x, y, scale, rotation] in moves {
        let size = scale.max(0.001) / zoom;
        let (sin, cos) = rotation.to_radians().sin_cos();
        let (ax, by) = (size * cos, size * sin);
        a.push(ax);
        b.push(by);
        tx.push(x - 0.5 + (ax - by) * 0.5);
        ty.push(y - 0.5 + (ax + by) * 0.5);
    }
    let (tx, ty, a, b) = (table(&tx, 0), table(&ty, 0), table(&a, 0), table(&b, 0));
    let mut out = String::new();
    // Top left, top right, bottom left, bottom right.
    for (i, (right, down)) in [(-1.0, -1.0), (1.0, -1.0), (-1.0, 1.0), (1.0, 1.0)].into_iter().enumerate() {
        let _ = write!(out, ":x{i}='{tx}+({a})*W*{}-({b})*H*{}'", right / 2.0, down / 2.0);
        let _ = write!(out, ":y{i}='{ty}+({b})*W*{}+({a})*H*{}'", right / 2.0, down / 2.0);
    }
    out
}

struct Film<'a> {
    plan: &'a Plan,
    facts: &'a [Facts],
    /// Frames in this segment.
    n: u64,
    g: Graph,
    /// For names that are used only once.
    next: usize,
    inputs: usize,
}

impl Film<'_> {
    fn rate(&self) -> String { format!("{}/{}", self.plan.fps.num, self.plan.fps.den) }
    fn canvas(&self, colour: &str) -> String {
        let (w, h) = (self.plan.frame.width, self.plan.frame.height);
        format!("color=c={colour}:s={w}x{h}:r={},format=gbrp,trim=end_frame={}", self.rate(), self.n)
    }
    fn number(&mut self) -> usize {
        self.next += 1;
        self.next - 1
    }
    fn input(&mut self, args: impl IntoIterator<Item = std::ffi::OsString>) -> String {
        self.g.inputs.extend(args);
        self.inputs += 1;
        format!("[{}:v:0]", self.inputs - 1)
    }

    /// A still repeated, one frame after another.
    fn repeat(&self) -> String {
        let (fps, n) = (self.plan.fps, self.n);
        format!(",trim=end_frame=1,loop=loop=-1:size=1,settb={}/{},setpts=N,fps={},trim=end_frame={n}", fps.den, fps.num, self.rate())
    }

    /// The frames of a video layer at the film's rate, and which colour matrix they are read with.
    fn video(&mut self, layer: &Layer) -> Result<(String, &'static str)> {
        let (fps, n) = (self.plan.fps, self.n);
        let seconds = n as f64 * fps.den as f64 / fps.num as f64;
        let input = self.plan.files.get(layer.input).ok_or("bad plan")?;
        let f = &self.facts[layer.input];
        let speed = if layer.rate == 0.0 { 1.0 } else { layer.rate.abs() };
        let held = layer.rate == 0.0;
        // Backwards is read forwards from the earliest moment, and then turned round.
        let from = if layer.rate < 0.0 { layer.seconds + layer.rate * (n - 1) as f64 * fps.den as f64 / fps.num as f64 } else { layer.seconds };
        // The reader holds the first frame before the file and the last one after it.
        let wanted = from.max(0.0).min(layer.limit);
        let seek = (wanted - 0.5).max(0.0);
        let mut args: Vec<std::ffi::OsString> = Vec::new();
        if seek > 0.0 {
            // Every frame from the key frame on: the one on screen may have started long before (screen
            // recordings), and an exact seek would throw it away.
            args.extend(["-noaccurate_seek".into(), "-ss".into(), format!("{seek:.6}").into()]);
        }
        args.extend(["-t".into(), format!("{:.6}", wanted - seek + seconds * speed + 2.0).into(), "-i".into(), file_arg(&input.path)]);
        let mut chain = self.input(args);
        // The viewer shows the last frame that has started half a millisecond after the asked time.
        let shift = f.origin + from + 0.0005;
        let last = f.origin + layer.limit + 0.0005;
        let pad = seconds + (from - layer.limit).max(0.0) / speed + 2.0;
        let faster = if speed == 1.0 { String::new() } else { format!("/{speed}") };
        let _ = write!(
            chain,
            "select='lte(t,{last:.6})',settb=AVTB,setpts='(PTS-({shift_us})){faster}',tpad=stop_mode=clone:stop_duration={pad:.3},fps=fps={}:start_time=0:round=up,trim=end_frame={n},",
            self.rate(), shift_us = (shift * 1e6).round() as i64,
        );
        if held {
            let _ = write!(chain, "{},", &self.repeat()[1..]);
        } else if layer.rate < 0.0 {
            let _ = write!(chain, "reverse,settb={}/{},setpts=N,", fps.den, fps.num);
        }
        Ok((chain, if f.assume_709 { "bt709" } else { "auto" }))
    }

    /// What is inside a compound, on a see-through canvas. It is drawn twice over black: in its colours, which gives
    /// them multiplied by their strength, and all in white, which gives the strength itself.
    fn compound(&mut self, layer: &Layer) -> Result<String> {
        let (mut colour, mut white) = (Vec::new(), Vec::new());
        for inner in &layer.inner {
            let l = self.layer(inner)?;
            let id = self.number();
            let _ = writeln!(self.g.filters, "{l}split[c{id}][t{id}];\n[t{id}]lutrgb=r=255:g=255:b=255[w{id}];");
            colour.push((inner, format!("[c{id}]")));
            white.push((inner, format!("[w{id}]")));
        }
        let colour = self.stack(&colour);
        let white = self.stack(&white);
        let id = self.number();
        // FFmpeg 8 has to be told that these colours carry their strength in them; before that it was never asked.
        let tagged = if tags_alpha() { "setparams=alpha_mode=premultiplied," } else { "" };
        let _ = writeln!(self.g.filters, "{white}extractplanes=r[a{id}];\n{colour}format=gbrap[p{id}];");
        Ok(format!("[p{id}][a{id}]alphamerge,{tagged}unpremultiply=inplace=1,"))
    }

    /// One layer's picture, ready to be laid over another: sized (unless it moves), coloured, at its strength.
    fn layer(&mut self, layer: &Layer) -> Result<String> {
        let id = self.number();
        let (w, h) = (self.plan.frame.width, self.plan.frame.height);
        let moving = !layer.moves.is_empty();
        let mut matrix = "auto";
        let mut chain = match layer.kind.as_str() {
            "title" => {
                let path = format!("title{}.png", layer.input);
                self.input(["-i".into(), path.into()])
            }
            "image" => {
                let input = self.plan.files.get(layer.input).ok_or("bad plan")?;
                // A % in a picture's name would otherwise be read as a numbered sequence.
                let plain = input.name.contains('%').then(|| ["-pattern_type".into(), "none".into()]);
                let args = plain.into_iter().flatten().chain(["-i".into(), file_arg(&input.path)]).collect::<Vec<_>>();
                self.input(args)
            }
            "compound" => self.compound(layer)?,
            _ => {
                let (chain, m) = self.video(layer)?;
                matrix = m;
                chain
            }
        };
        let still = matches!(layer.kind.as_str(), "title" | "image");
        // Fitted inside the frame, then the clip's scale. A moving picture is made as big as it ever gets and sized later.
        let size = if moving { layer.zoom.max(0.001) } else { layer.scale };
        let k = format!("min({w}/(iw*sar),{h}/ih)*{size}");
        if layer.kind == "title" && !moving {
            // Drawn for exactly this frame, with its place, size and turn in it.
            chain.push_str("format=gbrap");
        } else {
            let _ = write!(
                chain,
                "scale=w='max(1,round(iw*sar*{k}))':h='max(1,round(ih*{k}))':in_color_matrix={matrix}:flags=bicubic+accurate_rnd+full_chroma_int,format=gbrap,setsar=1"
            );
        }
        if let Some(lut) = layer.lut {
            let _ = write!(chain, ",lut3d=file=lut{lut}.cube:interp=trilinear");
        }
        if moving {
            if layer.moves.len() as u64 != self.n { return Err("bad plan".into()) }
            // A see-through margin, at least the size of the frame, with the picture exactly in its middle.
            let _ = write!(chain, ",pad=w='iw+2*ceil(max(4,{w}-iw)/2)':h='ih+2*ceil(max(4,{h}-ih)/2)':x='(ow-iw)/2':y='(oh-ih)/2':color=black@0");
            if still { chain.push_str(&self.repeat()) }
            // Sub-pixel, so that a slow zoom is smooth. Colours are weighed by their strength on the way, or edges turn grey.
            let _ = write!(
                chain,
                ",premultiply=inplace=1,perspective=sense=destination:interpolation=cubic:eval=frame{},unpremultiply=inplace=1,crop={w}:{h}:0:0",
                corners(&layer.moves, size)
            );
        } else {
            if layer.rotation.rem_euclid(360.0) != 0.0 {
                let a = layer.rotation.to_radians();
                let _ = write!(chain, ",rotate=a={a}:ow='rotw({a})':oh='roth({a})':c=black@0");
            }
            if still { chain.push_str(&self.repeat()) }
        }
        let first = *layer.alpha.first().ok_or("bad plan")?;
        if layer.alpha.len() > 1 {
            // A fade or a dissolve: the strength of every frame is sent to the filter just ahead of it.
            let fps = self.plan.fps;
            let mut commands = String::new();
            let mut was = first;
            for (frame, &alpha) in layer.alpha.iter().enumerate().skip(1) {
                if alpha == was { continue }
                was = alpha;
                let at = (frame as f64 - 0.5) * fps.den as f64 / fps.num as f64;
                let _ = writeln!(commands, "{at:.6} colorchannelmixer@a{id} aa {alpha};");
            }
            let file = format!("alpha{id}.cmd");
            let _ = write!(chain, ",sendcmd=f={file},colorchannelmixer@a{id}=aa={first}");
            self.g.commands.push((file, commands));
        } else if first < 1.0 {
            let _ = write!(chain, ",colorchannelmixer=aa={first}");
        }
        let _ = writeln!(self.g.filters, "{chain}[l{id}];");
        Ok(format!("[l{id}]"))
    }

    /// The layers over black, bottom first.
    fn stack(&mut self, layers: &[(&Layer, String)]) -> String {
        let place = |layer: &Layer| if layer.moves.is_empty() {
            format!("overlay=x='floor({}-overlay_w/2+0.5)':y='floor({}-overlay_h/2+0.5)':format=gbrp", layer.x, layer.y)
        } else {
            "overlay=format=gbrp".into()
        };
        let mut base = format!("[base{}]", self.number());
        let _ = writeln!(self.g.filters, "{}{base};", self.canvas("black"));
        let mut i = 0;
        while i < layers.len() {
            let (layer, stream) = &layers[i];
            let together = match &layer.group {
                Some(group) => layers[i..].iter().take_while(|(l, _)| l.group.as_ref() == Some(group)).count(),
                None => 1,
            };
            let over = format!("[base{}]", self.number());
            if together == 1 {
                let _ = writeln!(self.g.filters, "{base}{stream}{}{over};", place(layer));
            } else {
                // Cross dissolve: A*(1-t) + B*t, added together and then laid over what is below. On black, each layer
                // comes out multiplied by its alpha; the same layer in white gives the alpha itself.
                let id = self.number();
                let ids: Vec<usize> = layers[i..i + together].iter().map(|(l, stream)| {
                    let j = self.number();
                    let (black, place) = (self.canvas("black"), place(l));
                    let _ = writeln!(self.g.filters, "{stream}split[c{j}][w{j}];\n{black}[cb{j}];\n{black}[ab{j}];");
                    let _ = writeln!(self.g.filters, "[cb{j}][c{j}]{place}[colour{j}];");
                    let _ = writeln!(self.g.filters, "[w{j}]lutrgb=r=255:g=255:b=255[white{j}];\n[ab{j}][white{j}]{place}[alpha{j}];");
                    j
                }).collect();
                for part in ["colour", "alpha"] {
                    let mut sum = format!("[{part}{}]", ids[0]);
                    for j in &ids[1..] {
                        let _ = writeln!(self.g.filters, "{sum}[{part}{j}]blend=all_mode=addition[{part}sum{j}];");
                        sum = format!("[{part}sum{j}]");
                    }
                    let _ = writeln!(self.g.filters, "{sum}null[{part}all{id}];");
                }
                let _ = writeln!(self.g.filters, "[alphaall{id}]negate[hole{id}];\n{base}[hole{id}]blend=all_mode=multiply[under{id}];");
                let _ = writeln!(self.g.filters, "[under{id}][colourall{id}]blend=all_mode=addition{over};");
            }
            base = over;
            i += together;
        }
        base
    }
}

/// Whether this FFmpeg keeps track of how a picture's alpha is stored (8 and later).
fn tags_alpha() -> bool {
    static TAGS: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *TAGS.get_or_init(|| {
        let mut c = ffmpeg();
        c.args(["-f", "lavfi", "-i", "color=s=16x16,setparams=alpha_mode=premultiplied", "-frames:v", "1", "-f", "null", "-"]);
        c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success())
    })
}

fn graph(plan: &Plan, facts: &[Facts], segment: &Segment) -> Result<Graph> {
    let empty = Graph { inputs: Vec::new(), filters: String::new(), commands: Vec::new() };
    let mut film = Film { plan, facts, n: segment.frames, g: empty, next: 0, inputs: 0 };
    let layers = segment.layers.iter().map(|l| Ok((l, film.layer(l)?))).collect::<Result<Vec<_>>>()?;
    let base = film.stack(&layers);
    let _ = write!(
        film.g.filters,
        "{base}pad={}:{}:{}:{}:black,scale=out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int,format=yuv420p[v]",
        plan.width, plan.height, plan.frame.x, plan.frame.y
    );
    Ok(film.g)
}

// ---- sound -----------------------------------------------------------------------------------------------------------

/// keyValue() of src/core/animate.ts.
fn key_value(keys: &[Key], at: f64) -> f64 {
    let i = keys.partition_point(|k| k.at <= at);
    if i == 0 { return keys[0].value }
    let a = &keys[i - 1];
    let Some(b) = keys.get(i) else { return a.value };
    if a.ease == "hold" { return a.value }
    let t = (at - a.at) / (b.at - a.at);
    a.value + (b.value - a.value) * if a.ease == "smooth" { t * t * (3.0 - 2.0 * t) } else { t }
}

/// envelopeAt() of src/media/sound.ts.
fn envelope(level: f64, keys: &[Key], [fade_in, fade_out, cross_in, cross_out]: [[f64; 2]; 4], t: f64) -> f64 {
    let ramp = |[from, length]: [f64; 2]| ((t - from) / length).clamp(0.0, 1.0);
    let mut g = level;
    if !keys.is_empty() {
        let db = key_value(keys, t);
        g = if db <= -96.0 { 0.0 } else { 10f64.powf(db / 20.0) };
    }
    if fade_in[1] > 0.0 { g *= ramp(fade_in) }
    if fade_out[1] > 0.0 { g *= 1.0 - ramp(fade_out) }
    if cross_in[1] > 0.0 { g *= (ramp(cross_in) * std::f64::consts::FRAC_PI_2).sin() }
    if cross_out[1] > 0.0 { g *= (ramp(cross_out) * std::f64::consts::FRAC_PI_2).cos() }
    g
}

/// gainAt() of src/media/sound.ts: how loud a sound is at `t` seconds of the film.
fn gain(s: &Sound, t: f64) -> f64 {
    let own = envelope(s.level, &s.keys, [s.fade_in, s.fade_out, s.cross_in, s.cross_out], t);
    s.outer.iter().fold(own, |g, e| g * envelope(e.level, &e.keys, [e.fade_in, e.fade_out, e.cross_in, e.cross_out], t))
}

fn steady(s: &Sound) -> bool {
    s.keys.is_empty() && s.outer.is_empty() && [s.fade_in, s.fade_out, s.cross_in, s.cross_out].iter().all(|r| r[1] <= 0.0)
}

/// The filters that take a stretch of the file, already at RATE and the right way round, to another speed.
fn speed_filters(speed: f64, keep_pitch: bool) -> String {
    if speed == 1.0 { return String::new() }
    // Like a tape: the same samples, played faster or slower.
    if !keep_pitch { return format!(",asetrate={},aresample={RATE}", (RATE as f64 * speed).round() as u64) }
    // atempo only blends between half and double speed, so more than that takes several in a row.
    let mut left = speed;
    let mut chain = String::new();
    while !(0.5..=2.0).contains(&left) {
        let step: f64 = if left > 2.0 { 2.0 } else { 0.5 };
        let _ = write!(chain, ",atempo={step}");
        left /= step;
    }
    let _ = write!(chain, ",atempo={left}");
    chain
}

fn samples(seconds: f64) -> u64 { (seconds * RATE as f64).round().max(0.0) as u64 }

/// The stretch of the timeline [from, to) in samples: inputs and filter graph. Volumes that change are written to
/// files in `dir`, one number per sample, and multiplied in: sample exact and the same curves as in the viewer.
fn sound_graph(plan: &Plan, facts: &[Facts], sounds: &[&Sound], from: u64, to: u64, dir: &Path) -> Result<Graph> {
    let mut g = Graph { inputs: Vec::new(), filters: String::new(), commands: Vec::new() };
    let _ = writeln!(g.filters, "anullsrc=r={RATE}:cl=stereo,aformat=sample_fmts=fltp,atrim=end_sample={}[quiet];", to - from);
    let mut mixed = String::from("[quiet]");
    let (mut used, mut inputs) = (0, 0);
    for s in sounds {
        let first = from.max(samples(s.from));
        let last = to.min(samples(s.to));
        if last <= first { continue }
        let input = plan.files.get(s.file).ok_or("bad plan")?;
        let f = &facts[s.file];
        let i = used;
        used += 1;
        let speed = s.rate.unwrap_or(1.0);
        let k = speed.abs();
        // Where processing starts, at or before the first sample wanted. atempo places its pieces from where it began,
        // so it begins where the sound does, however the film is cut into stretches. Filters need a moment to settle.
        let begin = if s.keep_pitch && k != 1.0 { samples(s.from).min(first) }
            else if !s.eq.is_empty() { first - (first - samples(s.from).min(first)).min(RATE / 4) }
            else { first };
        let (lead, length) = (first - begin, last - begin);
        // Seconds into this sound, and into the file, there.
        let into = begin as f64 / RATE as f64 - s.from;
        let here = s.source + speed * into;
        // The stretch of the file needed: a little more than plays at another speed, for what the filters hold back.
        let span = if speed == 1.0 { length } else { samples((length as f64 / RATE as f64 + 0.2) * k) };
        let at = if speed < 0.0 { here - span as f64 / RATE as f64 } else { here };
        let seek = (at - 0.5).max(0.0);
        if seek > 0.0 { g.inputs.extend(["-ss".into(), format!("{seek:.6}").into()]) }
        g.inputs.extend(["-t".into(), format!("{:.6}", at - seek + span as f64 / RATE as f64 + 1.0).into(), "-i".into(), file_arg(&input.path)]);
        let source = inputs;
        inputs += 1;
        let stereo = match f.channels {
            1 => "c0=c0|c1=c0",
            // Surround: the centre channel carries the voices.
            5.. => "c0=c0+0.707*c2|c1=c1+0.707*c2",
            _ => "c0=c0|c1=c1",
        };
        let _ = write!(
            g.filters,
            "[{source}:a:0]asetpts=PTS-({origin})/TB,aresample={RATE}:async=1:first_pts=0,pan=stereo|{stereo},aformat=sample_fmts=fltp,apad,atrim=end_sample={span},asetpts=N/SR/TB",
            origin = f.origin + at,
        );
        if speed < 0.0 { g.filters.push_str(",areverse") }
        // Another speed or direction was given more of the file than it plays: cut to what the film needs.
        if speed != 1.0 { let _ = write!(g.filters, "{},asetpts=N/SR/TB,apad,atrim=end_sample={length}", speed_filters(k, s.keep_pitch)); }
        for [b0, b1, b2, a1, a2] in &s.eq { let _ = write!(g.filters, ",biquad=b0={b0}:b1={b1}:b2={b2}:a0=1:a1={a1}:a2={a2}"); }
        if lead > 0 { let _ = write!(g.filters, ",atrim=start_sample={lead}"); }
        g.filters.push_str(",asetpts=N/SR/TB");
        let delay = first - from;
        if steady(s) {
            let _ = writeln!(g.filters, ",volume={}:precision=float,adelay=delays={delay}S:all=1[s{i}];", s.level);
        } else {
            let curve: Vec<u8> = (first..last).flat_map(|n| (gain(s, n as f64 / RATE as f64) as f32).to_le_bytes()).collect();
            let name = format!("gain{i}.raw");
            fs::write(dir.join(&name), curve).map_err(text)?;
            g.inputs.extend(["-f".into(), "f32le".into(), "-ar".into(), "48000".into(), "-ac".into(), "1".into(), "-i".into(), name.into()]);
            let _ = writeln!(g.filters, "[x{i}];\n[{inputs}:a]asetpts=N/SR/TB,pan=stereo|c0=c0|c1=c0,aformat=sample_fmts=fltp[g{i}];\n[x{i}][g{i}]amultiply,adelay=delays={delay}S:all=1[s{i}];");
            inputs += 1;
        }
        let _ = write!(mixed, "[s{i}]");
    }
    if used == 0 {
        g.filters.push_str("[quiet]anull[a]");
    } else {
        // The same bend above -3 dB as limit() in src/media/sound.ts.
        let _ = write!(g.filters, "{mixed}amix=inputs={}:duration=first:normalize=0,aeval='{knee}|{knee}':c=same[a]", used + 1, knee = "if(lte(abs(val(ch)),0.7),val(ch),sgn(val(ch))*(0.7+0.07*tanh((abs(val(ch))-0.7)/0.07)))");
    }
    Ok(g)
}

/// Stretches that each have few enough sounds in them to open at once.
fn stretches(sounds: &[Sound], total: u64) -> Vec<(u64, u64, Vec<&Sound>)> {
    let mut all = Vec::new();
    let mut from = 0;
    while from < total {
        let mut to = total.min(from + LONGEST_STRETCH);
        loop {
            let here: Vec<&Sound> = sounds.iter().filter(|s| samples(s.from) < to && samples(s.to) > from).collect();
            if here.len() <= SOUNDS_AT_ONCE || to - from <= RATE {
                all.push((from, to, here));
                break;
            }
            to = from + (to - from) / 2;
        }
        from = to;
    }
    all
}

// ---- encoders --------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub enum Encoder { Nvenc, Vaapi(PathBuf), Qsv, X264, Vp9 }

impl Encoder {
    pub fn name(&self) -> &'static str {
        match self {
            Encoder::Nvenc => "h264_nvenc",
            Encoder::Vaapi(_) => "h264_vaapi",
            Encoder::Qsv => "h264_qsv",
            Encoder::X264 => "libx264",
            Encoder::Vp9 => "libvpx-vp9",
        }
    }
    fn hardware(&self) -> bool { matches!(self, Encoder::Nvenc | Encoder::Vaapi(_) | Encoder::Qsv) }
    /// Arguments that come before the inputs.
    fn device(&self) -> Vec<std::ffi::OsString> {
        match self {
            Encoder::Vaapi(device) => vec!["-vaapi_device".into(), device.into()],
            _ => Vec::new(),
        }
    }
    /// The end of the video filter chain, after the colours are labelled.
    fn upload(&self) -> &'static str {
        match self {
            Encoder::Vaapi(_) => ",format=nv12,hwupload",
            Encoder::Qsv => ",format=nv12",
            _ => "",
        }
    }
    fn args(&self, bitrate: u64) -> Vec<String> {
        let mut a: Vec<String> = vec!["-c:v".into(), self.name().into()];
        a.extend(["-b:v".into(), bitrate.to_string()]);
        match self {
            Encoder::X264 => a.extend(["-preset".into(), "medium".into()]),
            Encoder::Vp9 => a.extend(["-deadline", "good", "-cpu-used", "4", "-row-mt", "1"].map(String::from)),
            _ => a.extend(["-maxrate".into(), (bitrate * 3 / 2).to_string(), "-bufsize".into(), (bitrate * 2).to_string()]),
        }
        a
    }
}

const COLOURS: &str = "setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709";

/// Whether this computer can really do it: one frame of the export's size is encoded.
fn works(e: &Encoder, plan: &Plan) -> bool {
    let mut c = ffmpeg();
    c.args(e.device())
        .args(["-f", "lavfi", "-i"])
        .arg(format!("color=c=black:s={}x{}:r=30,format=yuv420p", plan.width, plan.height))
        .arg("-vf").arg(format!("{COLOURS}{}", e.upload()))
        .args(e.args(plan.video_bitrate))
        .args(["-frames:v", "1", "-f", "null", "-"]);
    c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success())
}

fn hardware_encoder(plan: &Plan) -> Option<Encoder> {
    if std::env::var_os("SEENDER_NO_HARDWARE").is_some() { return None }
    let mut all = vec![Encoder::Nvenc];
    let mut devices: Vec<PathBuf> = fs::read_dir("/dev/dri").into_iter().flatten().flatten().map(|e| e.path())
        .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("renderD")))
        .collect();
    devices.sort();
    all.extend(devices.into_iter().map(Encoder::Vaapi));
    all.push(Encoder::Qsv);
    all.into_iter().find(|e| works(e, plan))
}

// ---- running ---------------------------------------------------------------------------------------------------------

/// Kill and reap, so that nothing is left behind.
struct Running(Child);
impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn wait<E: From<String>>(child: &mut Running, cancel: &AtomicBool, mut tick: impl FnMut() -> std::result::Result<(), E>) -> std::result::Result<ExitStatus, E> {
    loop {
        if cancel.load(Ordering::Relaxed) { return Err(CANCELLED.to_string().into()) }
        if let Some(status) = child.0.try_wait().map_err(text)? { return Ok(status) }
        tick()?;
        thread::sleep(Duration::from_millis(20));
    }
}

/// The last lines FFmpeg said.
fn said(log: &Path) -> String {
    let all = fs::read_to_string(log).unwrap_or_default();
    let lines: Vec<&str> = all.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(6)..].join("\n")
}

/// Write the graph beside the command files and start FFmpeg in that folder, so that no name needs escaping.
fn prepare(dir: &Path, g: &Graph) -> Result<Command> {
    fs::write(dir.join("graph.txt"), &g.filters).map_err(text)?;
    for (name, body) in &g.commands { fs::write(dir.join(name), body).map_err(text)? }
    let mut c = ffmpeg();
    // -copyts: after a seek the frames keep the file's own timestamps, which the filters work with.
    c.current_dir(dir).args(["-nostdin", "-copyts"]).args(&g.inputs).args(["-/filter_complex", "graph.txt"]);
    Ok(c)
}

fn mix_sound(plan: &Plan, facts: &[Facts], dir: &Path, cancel: &AtomicBool, progress: &dyn Fn(f64, &str)) -> Result<PathBuf> {
    let total = (plan.frames as u128 * RATE as u128 * plan.fps.den as u128 + plan.fps.num as u128 / 2) / plan.fps.num as u128;
    let total = total as u64;
    let mixed = dir.join("sound.raw");
    let mut out = fs::File::create(&mixed).map_err(text)?;
    for (from, to, sounds) in stretches(&plan.sounds, total) {
        let g = sound_graph(plan, facts, &sounds, from, to, dir)?;
        let part = dir.join("part.raw");
        let log = dir.join("sound.log");
        let child = prepare(dir, &g)?
            .args(["-map", "[a]", "-f", "f32le", "-ar", "48000", "-ac", "2", "part.raw"])
            .stdout(Stdio::null()).stderr(fs::File::create(&log).map_err(text)?)
            .spawn().map_err(|e| format!("ffmpeg did not start, is it installed? {e}"))?;
        if !wait(&mut Running(child), cancel, || Ok::<_, String>(()))?.success() {
            return Err(format!("FFmpeg could not mix the sound.\n{}", said(&log)));
        }
        std::io::copy(&mut fs::File::open(&part).map_err(text)?, &mut out).map_err(text)?;
        progress(0.05 * to as f64 / total as f64, "Mixing the sound");
    }
    Ok(mixed)
}

#[derive(Debug)]
pub enum Failed {
    Encoder(String),
    Other(String),
    /// The file passed the plan's limit; the size the whole film was on its way to.
    TooBig(u64),
}
impl From<String> for Failed {
    fn from(e: String) -> Self { Failed::Other(e) }
}

/// One whole pass over the film with this encoder.
#[allow(clippy::too_many_arguments)]
fn encode(plan: &Plan, facts: &[Facts], dir: &Path, sound: &Path, part: &Path, encoder: &Encoder, cancel: &AtomicBool, progress: &dyn Fn(f64, &str)) -> std::result::Result<(), Failed> {
    let log = dir.join("encoder.log");
    let webm = plan.format == "webm";
    let mut c = ffmpeg();
    c.args(encoder.device())
        .args(["-f", "rawvideo", "-pix_fmt", "yuv420p", "-video_size"]).arg(format!("{}x{}", plan.width, plan.height))
        .arg("-framerate").arg(format!("{}/{}", plan.fps.num, plan.fps.den))
        .args(["-i", "pipe:0", "-f", "f32le", "-ar", "48000", "-ac", "2", "-i"]).arg(sound)
        .args(["-map", "0:v", "-map", "1:a", "-vf"]).arg(format!("{COLOURS}{}", encoder.upload()))
        .args(encoder.args(plan.video_bitrate))
        .args(["-color_range", "tv", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709"])
        .args(["-c:a", if webm { "libopus" } else { "aac" }, "-b:a"]).arg(plan.audio_bitrate.to_string())
        .args(["-ar", "48000", "-ac", "2"]);
    if webm { c.args(["-f", "webm"]); } else { c.args(["-movflags", "+faststart", "-f", "mp4"]); }
    c.args(["-progress", "pipe:1", "-nostats"]).arg(file_arg(part));
    let child = c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(fs::File::create(&log).map_err(text)?)
        .spawn().map_err(|e| format!("ffmpeg did not start, is it installed? {e}"))?;
    let mut child = Running(child);

    let done = Arc::new(AtomicU64::new(0));
    let lines = BufReader::new(child.0.stdout.take().expect("piped"));
    let counted = done.clone();
    // FFmpeg's own size of the file at that frame: the file on disk is ahead of the count, and an early guess would be far too high.
    let heavy = Arc::new(AtomicU64::new(0));
    let (weighed, frames, most) = (heavy.clone(), plan.frames, plan.max_bytes.unwrap_or(u64::MAX));
    let reader = thread::spawn(move || {
        for line in lines.lines().map_while(std::result::Result::ok) {
            if let Some(n) = line.strip_prefix("frame=").and_then(|n| n.trim().parse().ok()) { counted.store(n, Ordering::Relaxed) }
            if let Some(size) = line.strip_prefix("total_size=").and_then(|n| n.trim().parse::<u64>().ok()) && size > most {
                let n = counted.load(Ordering::Relaxed).max(1);
                weighed.store((size as f64 * frames as f64 / n as f64) as u64, Ordering::Relaxed);
            }
        }
    });
    let report = || {
        let n = done.load(Ordering::Relaxed);
        progress(0.05 + 0.94 * n as f64 / plan.frames as f64, &format!("Frame {n} of {}", plan.frames));
        // Not a wait of minutes for a file that is already too big.
        match heavy.load(Ordering::Relaxed) {
            0 => Ok(()),
            heading => Err(Failed::TooBig(heading)),
        }
    };

    let pipe: OwnedFd = OwnedFd::from(child.0.stdin.take().expect("piped"));
    let mut broken = None;
    for segment in &plan.segments {
        let g = graph(plan, facts, segment)?;
        let seg_log = dir.join("segment.log");
        let mut c = prepare(dir, &g)?;
        c.args(["-map", "[v]", "-frames:v"]).arg(segment.frames.to_string())
            .args(["-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "yuv420p", "pipe:1"])
            .stdout(Stdio::from(pipe.try_clone().map_err(text)?))
            .stderr(fs::File::create(&seg_log).map_err(text)?);
        let seg = c.spawn().map_err(|e| format!("ffmpeg did not start: {e}"))?;
        // The command holds its own end of the pipe until it is dropped.
        drop(c);
        if !wait(&mut Running(seg), cancel, report)?.success() {
            broken = Some(said(&seg_log));
            break;
        }
    }
    // No more frames: the encoder finishes the file.
    drop(pipe);
    let status = wait(&mut child, cancel, report)?;
    let _ = reader.join();
    // An encoder that dies takes the pipe with it, so it is looked at first.
    if !status.success() { return Err(Failed::Encoder(said(&log))) }
    if let Some(why) = broken { return Err(Failed::Other(format!("FFmpeg could not draw the film.\n{why}"))) }
    let written = done.load(Ordering::Relaxed);
    if written != plan.frames {
        return Err(Failed::Other(format!("The file came out {written} frames long instead of {}.", plan.frames)));
    }
    let size = fs::metadata(part).map_err(text)?.len();
    if plan.max_bytes.is_some_and(|most| size > most) { return Err(Failed::TooBig(size)) }
    Ok(())
}

/// Render into `part`. Returns what did the encoding. `dir` holds the title pictures and everything temporary.
/// `hardware` is the graphics card encoder to try first for MP4.
pub fn render(plan: &Plan, hardware: Option<Encoder>, dir: &Path, part: &Path, cancel: &AtomicBool, progress: &dyn Fn(f64, &str)) -> std::result::Result<String, Failed> {
    let missing: Vec<&str> = plan.files.iter().filter(|f| !f.path.is_file()).map(|f| f.name.as_str()).collect();
    if !missing.is_empty() {
        return Err(format!("Cannot export, missing: {}. Put them back, or delete the clips that use them.", missing.join(", ")).into());
    }
    if plan.frames == 0 || plan.fps.num == 0 || plan.fps.den == 0 || plan.segments.iter().map(|s| s.frames).sum::<u64>() != plan.frames {
        return Err("bad plan".to_string().into());
    }
    let mut known: HashMap<&Path, Facts> = HashMap::new();
    let mut all = Vec::with_capacity(plan.files.len());
    for f in &plan.files {
        if !known.contains_key(f.path.as_path()) { known.insert(&f.path, facts(&f.path)?); }
        all.push(known[f.path.as_path()].clone());
    }
    for (i, cube) in plan.luts.iter().enumerate() { fs::write(dir.join(format!("lut{i}.cube")), cube).map_err(text)? }
    let sound = mix_sound(plan, &all, dir, cancel, progress)?;

    let webm = plan.format == "webm";
    let first = if webm { Encoder::Vp9 } else { hardware.unwrap_or(Encoder::X264) };
    let fell_back = match encode(plan, &all, dir, &sound, part, &first, cancel, progress) {
        Ok(()) => None,
        Err(Failed::Encoder(why)) if first.hardware() => {
            eprintln!("{} failed, starting again with libx264:\n{why}", first.name());
            match encode(plan, &all, dir, &sound, part, &Encoder::X264, cancel, progress) {
                Ok(()) => Some(first.name()),
                Err(Failed::Encoder(why)) => return Err(why.into()),
                Err(e) => return Err(e),
            }
        }
        Err(Failed::Encoder(why)) => return Err(format!("FFmpeg could not write the file.\n{why}").into()),
        Err(e) => return Err(e),
    };
    let audio = if webm { "Opus" } else { "AAC" };
    Ok(match fell_back {
        Some(failed) => format!("FFmpeg libx264 + AAC, on the processor because {failed} failed part way"),
        None if first.hardware() => format!("FFmpeg {} + {audio}, on the graphics card", first.name()),
        None => format!("FFmpeg {} + {audio}, on the processor", first.name()),
    })
}

// ---- commands --------------------------------------------------------------------------------------------------------

struct Job { dir: PathBuf, cancel: AtomicBool, running: AtomicBool }

#[derive(Default)]
pub struct Exports(Mutex<HashMap<u64, Arc<Job>>>, AtomicU64);

impl Exports {
    fn job(&self, id: u64) -> Result<Arc<Job>> {
        self.0.lock().unwrap().get(&id).cloned().ok_or_else(|| CANCELLED.into())
    }
    fn forget(&self, id: u64) {
        if let Some(job) = self.0.lock().unwrap().remove(&id) { let _ = fs::remove_dir_all(&job.dir); }
    }
}

/// Where to save. Unlike save_dialog, nothing is created or emptied: a cancelled export leaves an old file alone.
#[tauri::command(async)]
pub fn export_dialog(app: AppHandle, allowed: State<Allowed>, name: String, format: String) -> Result<Option<PathBuf>> {
    let extension = if format == "webm" { "webm" } else { "mp4" };
    let dialog = app.dialog().file().set_file_name(name).add_filter(extension.to_uppercase(), &[extension]);
    let Some(file) = dialog.blocking_save_file() else { return Ok(None) };
    let path = file.into_path().map_err(text)?;
    allowed.0.lock().unwrap().insert(path.clone());
    Ok(Some(path))
}

#[tauri::command(async)]
pub fn export_begin(exports: State<Exports>) -> Result<u64> {
    let id = exports.1.fetch_add(1, Ordering::Relaxed);
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(text)?.as_nanos();
    let dir = std::env::temp_dir().join(format!("seender-export-{}-{stamp}", std::process::id()));
    fs::DirBuilder::new().mode(0o700).create(&dir).map_err(text)?;
    exports.0.lock().unwrap().insert(id, Arc::new(Job { dir, cancel: false.into(), running: false.into() }));
    Ok(id)
}

/// A title drawn by the page, as PNG bytes. The job and the title's number are in the headers.
#[tauri::command(async)]
pub fn export_title(exports: State<Exports>, request: Request) -> Result<()> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err("no bytes".into()) };
    let number = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()?.parse::<u64>().ok()).ok_or("bad header");
    let job = exports.job(number("job")?)?;
    fs::write(job.dir.join(format!("title{}.png", number("title")?)), bytes).map_err(text)
}

/// `TooBig`: nothing was saved, and the size the whole film was on its way to.
#[derive(Serialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub enum Exported { Done { bytes: u64, encoder: String }, TooBig { too_big: u64 } }

#[derive(Serialize, Clone)]
pub struct Step { fraction: f64, note: String }

#[tauri::command(async)]
pub fn export_run(app: AppHandle, allowed: State<Allowed>, exports: State<Exports>, job: u64, plan: Plan, output: PathBuf, progress: Channel<Step>) -> Result<Exported> {
    let current = exports.job(job)?;
    current.running.store(true, Ordering::SeqCst);
    let result = (|| {
        if !allowed.0.lock().unwrap().contains(&output) { return Err("this path was not chosen by you".to_string()) }
        let scope = app.asset_protocol_scope();
        if let Some(f) = plan.files.iter().find(|f| !scope.is_allowed(&f.path)) {
            return Err(format!("SeEnder was not allowed to read {}", f.name));
        }
        let target = output.canonicalize().ok();
        if target.is_some() && plan.files.iter().any(|f| f.path.canonicalize().ok() == target) {
            return Err("That file is used in the film. Save the export under another name.".into());
        }
        let mut name = output.file_name().ok_or("the file has no name")?.to_os_string();
        name.push(".part");
        let part = output.with_file_name(name);
        let report = |fraction: f64, note: &str| { let _ = progress.send(Step { fraction, note: note.into() }); };
        let hardware = if plan.format == "webm" { None } else { hardware_encoder(&plan) };
        let rendered = match render(&plan, hardware, &current.dir, &part, &current.cancel, &report) {
            Ok(encoder) => Ok(encoder),
            Err(Failed::TooBig(too_big)) => {
                let _ = fs::remove_file(&part);
                return Ok(Exported::TooBig { too_big });
            }
            Err(Failed::Encoder(why) | Failed::Other(why)) => Err(why),
        };
        let done = rendered.and_then(|encoder| {
                if current.cancel.load(Ordering::Relaxed) { return Err(CANCELLED.into()) }
                fs::rename(&part, &output).map_err(|e| format!("{}: {e}", output.display()))?;
                let bytes = fs::metadata(&output).map_err(text)?.len();
                report(1.0, &encoder);
                Ok(Exported::Done { bytes, encoder })
            });
        if done.is_err() { let _ = fs::remove_file(&part); }
        done
    })();
    exports.forget(job);
    result
}

/// Stops FFmpeg; export_run then removes what it made. A job that never ran is removed here.
#[tauri::command]
pub fn export_cancel(exports: State<Exports>, job: u64) {
    if let Ok(current) = exports.job(job) {
        current.cancel.store(true, Ordering::SeqCst);
        if !current.running.load(Ordering::SeqCst) { exports.forget(job) }
    }
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod sound_tests;
