//! Real renders of small generated files. They need ffmpeg, as the app does.
use super::*;

struct Scratch(PathBuf);
impl Scratch {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("seender-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }
}
impl Drop for Scratch {
    fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
}

fn run(args: &[&str]) -> Vec<u8> {
    let out = ffmpeg().args(args).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    out.stdout
}

/// A lossless clip in which frame n is flat grey of luma 16 + 4n, at any frame rate.
fn counter(dir: &Path, name: &str, rate: &str, frames: u32) -> Input {
    let path = dir.join(name);
    run(&[
        "-f", "lavfi", "-i", &format!("color=black:s=64x36:r={rate},format=yuv420p,geq=lum=16+4*N:cb=128:cr=128"),
        "-frames:v", &frames.to_string(), "-c:v", "libx264", "-qp", "0", "-color_range", "tv", path.to_str().unwrap(),
    ]);
    Input { path, name: name.into() }
}

fn layer(input: usize, seconds: f64, alpha: Vec<f64>) -> Layer {
    Layer { kind: "video".into(), input, seconds, limit: 100.0, alpha, group: None, x: 32.0, y: 18.0, scale: 1.0, rotation: 0.0,
        rate: 1.0, moves: Vec::new(), zoom: 1.0, lut: None, inner: Vec::new() }
}

fn plan(files: Vec<Input>, segments: Vec<Segment>) -> Plan {
    Plan {
        format: "mp4".into(), width: 64, height: 36, frame: Frame { width: 64, height: 36, x: 0, y: 0 },
        fps: Fps { num: 30, den: 1 }, frames: segments.iter().map(|s| s.frames).sum(),
        video_bitrate: 2_000_000, audio_bitrate: 128_000, max_bytes: None, files, luts: Vec::new(), segments, sounds: Vec::new(),
    }
}

/// Mean luma of every frame of a file.
fn lumas(path: &Path) -> Vec<f64> {
    let raw = run(&["-i", path.to_str().unwrap(), "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"]);
    raw.chunks(64 * 36 * 3 / 2).map(|f| f[..64 * 36].iter().map(|&v| v as f64).sum::<f64>() / (64.0 * 36.0)).collect()
}

fn rendered(dir: &Scratch, plan: &Plan) -> (PathBuf, String) {
    let part = dir.0.join("out.mp4.part");
    let encoder = render(plan, None, &dir.0, &part, &AtomicBool::new(false), &|_, _| {}).unwrap();
    (part, encoder)
}

#[test]
fn shows_the_source_frame_the_viewer_shows() {
    let dir = Scratch::new("frames");
    // Phone footage: 353/12 frames a second in a 30 fps film, from 7 project frames in.
    let input = counter(&dir.0, "odd rate %d.mkv", "353/12", 50);
    let start = 7.0 / 30.0;
    let plan = plan(vec![input], vec![Segment { frames: 30, layers: vec![layer(0, start, vec![1.0])] }]);
    let (out, encoder) = rendered(&dir, &plan);
    assert_eq!(encoder, "FFmpeg libx264 + AAC, on the processor");
    let got = lumas(&out);
    assert_eq!(got.len(), 30);
    for (n, luma) in got.iter().enumerate() {
        // Matroska stores times in milliseconds: the frame on screen is the last one started.
        let t = start + n as f64 / 30.0 + 0.0005;
        let index = (0..50).take_while(|i| (*i as f64 * 12.0 / 353.0 * 1000.0).round() / 1000.0 <= t).count() - 1;
        let want = 16.0 + 4.0 * index as f64;
        assert!((luma - want).abs() < 1.5, "frame {n}: luma {luma}, source frame {index} has {want}");
    }
}

#[test]
fn holds_the_end_frames_outside_the_file() {
    let dir = Scratch::new("ends");
    let input = counter(&dir.0, "short.mp4", "30", 10);
    let mut early = layer(0, -3.0 / 30.0, vec![1.0]);
    early.limit = 10.0 / 30.0 - 0.001;
    let mut late = early.clone();
    late.seconds = 8.0 / 30.0;
    let plan = plan(vec![input], vec![Segment { frames: 5, layers: vec![early] }, Segment { frames: 5, layers: vec![late] }]);
    let got = lumas(&rendered(&dir, &plan).0);
    let want = [0, 0, 0, 0, 1, 8, 9, 9, 9, 9].map(|i| 16.0 + 4.0 * i as f64);
    assert_eq!(got.len(), 10);
    for (g, w) in got.iter().zip(want) { assert!((g - w).abs() < 1.5, "{got:?}") }
}

#[test]
fn a_dissolve_adds_both_sides_and_a_fade_follows_the_plan() {
    let dir = Scratch::new("mix");
    let grey = |name: &str, luma: u8| {
        let path = dir.0.join(name);
        run(&["-f", "lavfi", "-i", &format!("color=black:s=64x36:r=30,format=yuv420p,geq=lum={luma}:cb=128:cr=128"), "-t", "1",
            "-c:v", "libx264", "-qp", "0", "-color_range", "tv", path.to_str().unwrap()]);
        Input { path, name: name.into() }
    };
    let files = vec![grey("a.mp4", 60), grey("b.mp4", 200)];
    let side = |input, alpha: Vec<f64>| Layer { group: Some("x".into()), ..layer(input, 0.0, alpha) };
    let t = [0.125, 0.375, 0.625, 0.875];
    let plan = plan(files, vec![
        Segment { frames: 4, layers: vec![side(0, t.map(|t| 1.0 - t).to_vec()), side(1, t.to_vec())] },
        Segment { frames: 4, layers: vec![layer(1, 0.0, vec![0.0, 0.25, 0.5, 1.0])] },
    ]);
    let got = lumas(&rendered(&dir, &plan).0);
    let mix = t.map(|t| 60.0 * (1.0 - t) + 200.0 * t);
    // Over black (luma 16): 16 + alpha * (200 - 16).
    let fade = [0.0, 0.25, 0.5, 1.0].map(|a| 16.0 + a * 184.0);
    for (g, w) in got.iter().zip(mix.into_iter().chain(fade)) { assert!((g - w).abs() < 3.0, "{got:?}") }
}

fn tone(dir: &Path, name: &str) -> Input {
    let path = dir.join(name);
    run(&["-f", "lavfi", "-i", "aevalsrc=0.5:s=48000:d=4", path.to_str().unwrap()]);
    Input { path, name: name.into() }
}

#[test]
fn mixes_sound_to_the_sample_with_the_viewers_ramps() {
    let dir = Scratch::new("sound");
    let mut p = plan(vec![tone(&dir.0, "tone.wav")], vec![Segment { frames: 90, layers: vec![] }]);
    let sound = |from: f64, to: f64| Sound {
        file: 0, from, to, source: 0.25, level: 1.0, fade_in: [from, 0.0], fade_out: [to, 0.0], cross_in: [0.0, 0.0], cross_out: [0.0, 0.0], ..Default::default()
    };
    p.sounds = vec![
        Sound { fade_in: [0.5, 0.5], cross_out: [1.5, 0.5], ..sound(0.5, 2.0) },
        Sound { level: 0.5, ..sound(2.5, 2.75) },
    ];
    let all = [facts(&p.files[0].path).unwrap()];
    let cancel = AtomicBool::new(false);
    let mixed = mix_sound(&p, &all, &dir.0, &cancel, &|_, _| {}).unwrap();
    let raw = fs::read(mixed).unwrap();
    assert_eq!(raw.len(), 3 * 48000 * 8);
    let left = |t: f64| f32::from_le_bytes(raw[(t * 48000.0) as usize * 8..][..4].try_into().unwrap()) as f64;
    let near = |t: f64, want: f64| assert!((left(t) - want).abs() < 0.003, "at {t}: {} instead of {want}", left(t));
    near(0.4999, 0.0);
    near(0.75, 0.25);
    near(1.25, 0.5);
    // Equal power: cos(45 degrees) half way through the cross fade.
    near(1.75, 0.5 * std::f64::consts::FRAC_1_SQRT_2);
    near(2.25, 0.0);
    near(2.4999, 0.0);
    near(2.5001, 0.25);
    near(2.7501, 0.0);
}

#[test]
fn opens_only_a_few_sounds_at_a_time() {
    let many: Vec<Sound> = (0..150).map(|i| Sound {
        file: 0, from: i as f64 * 0.5, to: i as f64 * 0.5 + 0.5, source: 0.0, level: 1.0,
        fade_in: [0.0, 0.0], fade_out: [0.0, 0.0], cross_in: [0.0, 0.0], cross_out: [0.0, 0.0], ..Default::default()
    }).collect();
    let total = 75 * RATE;
    let all = stretches(&many, total);
    assert!(all.iter().all(|(_, _, s)| s.len() <= SOUNDS_AT_ONCE));
    assert_eq!(all.iter().map(|(from, to, _)| to - from).sum::<u64>(), total);
}

#[test]
fn starts_again_on_the_processor_when_the_graphics_card_fails() {
    let dir = Scratch::new("fallback");
    let p = plan(vec![counter(&dir.0, "a.mp4", "30", 10)], vec![Segment { frames: 10, layers: vec![layer(0, 0.0, vec![1.0])] }]);
    let part = dir.0.join("out.part");
    // A device that is not there: the encoder process fails.
    let broken = Encoder::Vaapi("/dev/dri/none".into());
    let encoder = render(&p, Some(broken), &dir.0, &part, &AtomicBool::new(false), &|_, _| {}).unwrap();
    assert_eq!(encoder, "FFmpeg libx264 + AAC, on the processor because h264_vaapi failed part way");
    assert_eq!(lumas(&part).len(), 10);
}

#[test]
fn stops_when_cancelled_and_names_missing_files() {
    let dir = Scratch::new("cancel");
    let p = plan(vec![counter(&dir.0, "a.mp4", "30", 10)], vec![Segment { frames: 10, layers: vec![layer(0, 0.0, vec![1.0])] }]);
    let part = dir.0.join("out.part");
    let cancelled = render(&p, None, &dir.0, &part, &AtomicBool::new(true), &|_, _| {});
    assert!(matches!(cancelled, Err(Failed::Other(why)) if why == CANCELLED));

    let gone = plan(vec![Input { path: dir.0.join("gone.mp4"), name: "gone.mp4".into() }], vec![Segment { frames: 1, layers: vec![] }]);
    let Err(Failed::Other(why)) = render(&gone, None, &dir.0, &part, &AtomicBool::new(false), &|_, _| {}) else { panic!("rendered without its file") };
    assert!(why.contains("missing: gone.mp4"), "{why}");
}

#[test]
fn seeking_into_a_file_keeps_its_own_times() {
    let dir = Scratch::new("seek");
    // Far into both files, so that FFmpeg has to seek: key frames every 10 frames, and a sound that counts seconds.
    let path = dir.0.join("long.mp4");
    run(&["-f", "lavfi", "-i", "color=black:s=64x36:r=30,format=yuv420p,geq=lum=16+4*mod(N\\,50):cb=128:cr=128", "-frames:v", "150",
        "-c:v", "libx264", "-qp", "0", "-g", "10", "-color_range", "tv", path.to_str().unwrap()]);
    let ramp = dir.0.join("ramp.wav");
    run(&["-f", "lavfi", "-i", "aevalsrc=t/10:s=48000:d=6", "-c:a", "pcm_f32le", ramp.to_str().unwrap()]);
    let files = vec![Input { path, name: "long.mp4".into() }, Input { path: ramp, name: "ramp.wav".into() }];
    let mut p = plan(files, vec![Segment { frames: 30, layers: vec![layer(0, 107.0 / 30.0, vec![1.0])] }]);
    let got = lumas(&rendered(&dir, &p).0);
    for (n, luma) in got.iter().enumerate() {
        let want = 16.0 + 4.0 * ((107 + n) % 50) as f64;
        assert!((luma - want).abs() < 1.5, "frame {n}: {luma} instead of {want}");
    }
    p.sounds = vec![Sound { file: 1, from: 0.0, to: 1.0, source: 3.25, level: 1.0, fade_in: [0.0, 0.0], fade_out: [0.0, 0.0], cross_in: [0.0, 0.0], cross_out: [0.0, 0.0], ..Default::default() }];
    let all = [Facts::default(), facts(&p.files[1].path).unwrap()];
    let raw = fs::read(mix_sound(&p, &all, &dir.0, &AtomicBool::new(false), &|_, _| {}).unwrap()).unwrap();
    for i in [0usize, 24_000, 47_999] {
        let got = f32::from_le_bytes(raw[i * 8..][..4].try_into().unwrap()) as f64;
        let want = (3.25 + i as f64 / 48000.0) / 10.0;
        assert!((got - want).abs() < 1e-4, "sample {i}: {got} instead of {want}");
    }
}

#[test]
fn a_frame_that_started_long_before_is_still_the_one_shown() {
    let dir = Scratch::new("vfr");
    // Like a screen recording: nothing moves for three seconds, so no frames are stored.
    let path = dir.0.join("screen.mp4");
    run(&["-f", "lavfi", "-i", "color=black:s=64x36:r=30,format=yuv420p,geq=lum=16+N:cb=128:cr=128,select='lt(n,30)+gte(n,120)'", "-frames:v", "60",
        "-fps_mode", "vfr", "-c:v", "libx264", "-qp", "0", "-g", "10", "-color_range", "tv", path.to_str().unwrap()]);
    // Three seconds in: the frame on screen is number 29, then nothing until number 120 at four seconds. A gap follows.
    let p = plan(vec![Input { path, name: "screen.mp4".into() }], vec![
        Segment { frames: 35, layers: vec![layer(0, 3.0, vec![1.0])] },
        Segment { frames: 2, layers: vec![] },
    ]);
    let got = lumas(&rendered(&dir, &p).0);
    let want: Vec<f64> = (0..37).map(|n| if n >= 35 { 16.0 } else if n < 30 { 45.0 } else { (16 + 120 + n - 30) as f64 }).collect();
    assert_eq!(got.len(), 37);
    for (n, (g, w)) in got.iter().zip(&want).enumerate() { assert!((g - w).abs() < 0.8, "frame {n}: {g} instead of {w}") }
}

/// Every frame of a 64x36 render as luma rows.
fn pictures(path: &Path) -> Vec<Vec<u8>> {
    let raw = run(&["-i", path.to_str().unwrap(), "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"]);
    raw.chunks(64 * 36 * 3 / 2).map(|f| f[..64 * 36].to_vec()).collect()
}

#[test]
fn plays_faster_backwards_and_holds() {
    let dir = Scratch::new("speed");
    let input = counter(&dir.0, "a.mp4", "30", 50);
    let at = |frame: f64, rate: f64| Layer { rate, ..layer(0, frame / 30.0, vec![1.0]) };
    let plan = plan(vec![input], vec![
        Segment { frames: 6, layers: vec![at(3.0, 2.0)] },
        Segment { frames: 6, layers: vec![at(20.0, 0.5)] },
        Segment { frames: 6, layers: vec![at(30.0, -1.0)] },
        Segment { frames: 4, layers: vec![at(40.0, 0.0)] },
        Segment { frames: 4, layers: vec![at(4.0, -2.0)] },
    ]);
    let got = lumas(&rendered(&dir, &plan).0);
    let want: Vec<f64> = [3, 5, 7, 9, 11, 13, 20, 20, 21, 21, 22, 22, 30, 29, 28, 27, 26, 25, 40, 40, 40, 40, 4, 2, 0, 0]
        .iter().map(|&i| 16.0 + 4.0 * i as f64).collect();
    assert_eq!(got.len(), want.len());
    for (n, (g, w)) in got.iter().zip(&want).enumerate() { assert!((g - w).abs() < 1.5, "frame {n}: {g} instead of {w}: {got:?}") }
}

/// A grey square of 16x16 pixels in a still of 64x36, the rest see-through.
fn square(dir: &Path) -> Input {
    let path = dir.join("square.png");
    run(&["-f", "lavfi", "-i", "color=white:s=64x36,format=rgba,geq=r=255:g=255:b=255:a='255*between(X,24,39)*between(Y,10,25)'", "-frames:v", "1", path.to_str().unwrap()]);
    Input { path, name: "square.png".into() }
}

fn still(x: f64, y: f64, scale: f64) -> Layer {
    Layer { kind: "image".into(), x, y, scale, ..layer(0, 0.0, vec![1.0]) }
}

/// The middle of what is lit, and how much of the frame it covers in pixels.
fn weight(frame: &[u8]) -> (f64, f64, f64) {
    let (mut x, mut y, mut all) = (0.0, 0.0, 0.0);
    for (i, &v) in frame.iter().enumerate() {
        let lit = (v as f64 - 16.0).max(0.0) / 219.0;
        x += lit * ((i % 64) as f64 + 0.5);
        y += lit * ((i / 64) as f64 + 0.5);
        all += lit;
    }
    (x / all, y / all, all)
}

#[test]
fn a_moving_picture_goes_by_parts_of_a_pixel_to_where_the_plan_says() {
    let dir = Scratch::new("move");
    // A pan of a tenth of a pixel a frame, then a slow zoom.
    let pan = Layer { moves: (0..20).map(|i| [28.0 + 0.1 * i as f64, 18.0, 1.0, 0.0]).collect(), ..still(0.0, 0.0, 1.0) };
    let zoom = Layer { moves: (0..20).map(|i| [32.0, 18.0, 1.0 + 0.01 * i as f64, 0.0]).collect(), zoom: 1.19, ..still(0.0, 0.0, 1.0) };
    let p = plan(vec![square(&dir.0)], vec![Segment { frames: 20, layers: vec![pan] }, Segment { frames: 20, layers: vec![zoom] }]);
    let got = pictures(&rendered(&dir, &p).0);
    for i in 0..20 {
        let (x, y, area) = weight(&got[i]);
        assert!((x - (28.0 + 0.1 * i as f64)).abs() < 0.15 && (y - 18.0).abs() < 0.15, "pan {i}: {x} {y}");
        assert!((area - 256.0).abs() < 8.0, "pan {i}: {area}");
        let (x, y, area) = weight(&got[20 + i]);
        let want = 256.0 * (1.0 + 0.01 * i as f64).powi(2);
        assert!((x - 32.0).abs() < 0.15 && (y - 18.0).abs() < 0.15, "zoom {i}: {x} {y}");
        assert!((area - want).abs() < 9.0, "zoom {i}: {area} instead of {want}");
        // It only ever grows: no jumping to and fro between whole pixels.
        if i > 0 { assert!(area > weight(&got[19 + i]).2, "zoom {i} did not grow") }
    }
}

#[test]
fn a_compound_is_one_picture_with_its_own_place_strength_and_colour() {
    let dir = Scratch::new("compound");
    let inner = Layer { x: 40.0, ..still(0.0, 18.0, 1.0) };
    let group = |alpha: f64, scale: f64, lut| Layer {
        kind: "compound".into(), alpha: vec![alpha], scale, lut, inner: vec![inner.clone()], ..layer(0, 0.0, vec![1.0])
    };
    let mut p = plan(vec![square(&dir.0)], vec![
        Segment { frames: 2, layers: vec![group(1.0, 1.0, None)] },
        Segment { frames: 2, layers: vec![group(0.5, 0.5, None)] },
        // Turned to negative: the white square goes black on the grey underneath, and nothing around it changes.
        Segment { frames: 2, layers: vec![still(32.0, 18.0, 4.0), group(1.0, 1.0, Some(0))] },
    ]);
    let mut cube = "LUT_3D_SIZE 2\n".to_string();
    for i in 0..8 { let _ = writeln!(cube, "{} {} {}", 1 - i % 2, 1 - i / 2 % 2, 1 - i / 4); }
    p.luts = vec![cube];
    let got = pictures(&rendered(&dir, &p).0);
    let (x, y, area) = weight(&got[0]);
    assert!((x - 40.0).abs() < 0.1 && (y - 18.0).abs() < 0.1 && (area - 256.0).abs() < 4.0, "{x} {y} {area}");
    // Half the size about the middle of the frame, half as strong.
    let (x, _, area) = weight(&got[2]);
    assert!((x - 36.0).abs() < 0.3 && (area - 32.0).abs() < 3.0, "{x} {area}");
    let at = |frame: &[u8], x: usize, y: usize| frame[y * 64 + x];
    assert!(at(&got[4], 40, 18) < 18 && at(&got[4], 24, 18) > 232, "{} {}", at(&got[4], 40, 18), at(&got[4], 24, 18));
}

#[test]
fn stops_when_the_file_passes_its_limit() {
    let dir = Scratch::new("limit");
    let noise = dir.0.join("noise.mp4");
    run(&["-f", "lavfi", "-i", "nullsrc=s=640x360:r=30,geq=random(1)*255:128:128", "-frames:v", "90", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "20", noise.to_str().unwrap()]);
    let mut p = plan(vec![Input { path: noise, name: "noise.mp4".into() }], vec![Segment { frames: 90, layers: vec![layer(0, 0.0, vec![1.0])] }]);
    (p.width, p.height, p.frame.width, p.frame.height) = (640, 360, 640, 360);
    p.video_bitrate = 8_000_000;
    let (part, _) = rendered(&dir, &p);
    let whole = fs::metadata(&part).unwrap().len();
    p.max_bytes = Some(whole / 4);
    let Err(Failed::TooBig(heading)) = render(&p, None, &dir.0, &part, &AtomicBool::new(false), &|_, _| {}) else { panic!("kept a file over its limit") };
    // What it was heading for is near what it came to.
    assert!(heading > whole / 2 && heading < whole * 2, "heading for {heading}, came to {whole}");
    p.max_bytes = Some(whole * 2);
    render(&p, None, &dir.0, &part, &AtomicBool::new(false), &|_, _| {}).unwrap();
}
