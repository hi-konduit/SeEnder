//! Speed, EQ and volume keyframes in the mix, with real numbers. And a door for tests/sound-paths.test.ts, which
//! compares this mix with the browser's.
use super::*;

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("seender-sound-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

/// The left channel of a plan's mix.
fn mixed(plan: &Plan, dir: &Path) -> Vec<f64> {
    let all: Vec<Facts> = plan.files.iter().map(|f| facts(&f.path).unwrap()).collect();
    let raw = fs::read(mix_sound(plan, &all, dir, &AtomicBool::new(false), &|_, _| {}).unwrap()).unwrap();
    raw.chunks(8).map(|s| f32::from_le_bytes(s[..4].try_into().unwrap()) as f64).collect()
}

fn plan_of(dir: &Path, expression: &str, seconds: u64, sounds: Vec<Sound>) -> Plan {
    let path = dir.join("in.wav");
    let out = ffmpeg().args(["-f", "lavfi", "-i", &format!("aevalsrc='{expression}':s=48000:d=4"), "-c:a", "pcm_f32le"]).arg(&path).output().unwrap();
    assert!(out.status.success());
    Plan {
        format: "mp4".into(), width: 64, height: 36, frame: Frame { width: 64, height: 36, x: 0, y: 0 }, fps: Fps { num: 30, den: 1 },
        frames: seconds * 30, video_bitrate: 1_000_000, audio_bitrate: 128_000, max_bytes: None, files: vec![Input { path, name: "in.wav".into() }],
        luts: vec![], segments: vec![Segment { frames: seconds * 30, layers: vec![] }], sounds,
    }
}

fn whole(to: f64) -> Sound { Sound { to, level: 1.0, ..Default::default() } }

/// Cycles a second between two moments, counted by the upward zero crossings.
fn pitch(x: &[f64], from: f64, to: f64) -> f64 {
    let part = &x[(from * 48000.0) as usize..(to * 48000.0) as usize];
    part.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count() as f64 / (to - from)
}

#[test]
fn speed_keeps_the_pitch_or_changes_it_like_a_tape() {
    let dir = scratch("speed");
    for (rate, keep, want) in [(2.0, true, 440.0), (2.0, false, 880.0), (0.25, true, 440.0), (3.0, true, 440.0), (0.5, false, 220.0), (-1.0, false, 440.0)] {
        let sound = Sound { rate: Some(rate), keep_pitch: keep, source: if rate < 0.0 { 3.0 } else { 0.0 }, ..whole(1.0) };
        let got = pitch(&mixed(&plan_of(&dir, "0.5*sin(440*2*PI*t)", 1, vec![sound]), &dir), 0.2, 0.8);
        assert!((got - want).abs() <= 4.0, "rate {rate} keep {keep}: {got} Hz instead of {want}");
    }
}

#[test]
fn reverse_plays_the_file_from_the_far_end() {
    let dir = scratch("reverse");
    // The sample's value is its time, so backwards from 3 s it falls from 0.3.
    let got = mixed(&plan_of(&dir, "t/10", 2, vec![Sound { rate: Some(-1.0), source: 3.0, ..whole(2.0) }]), &dir);
    for i in [0usize, 24_000, 95_999] {
        let want = (3.0 - i as f64 / 48000.0) / 10.0;
        assert!((got[i] - want).abs() < 1e-4, "sample {i}: {} instead of {want}", got[i]);
    }
}

#[test]
fn a_reversed_sound_stops_where_it_should() {
    let dir = scratch("reverse-end");
    let got = mixed(&plan_of(&dir, "0.5", 2, vec![Sound { rate: Some(-1.0), source: 3.0, ..whole(1.0) }]), &dir);
    assert!((got[47_999] - 0.5).abs() < 1e-4);
    assert!(got[48_001..].iter().all(|&x| x == 0.0), "{}", got[48_100]);
}

#[test]
fn volume_keyframes_and_outer_envelopes_to_the_sample() {
    let dir = scratch("keys");
    let key = |at: f64, value: f64, ease: &str| Key { at, value, ease: ease.into() };
    let sound = Sound {
        keys: vec![key(0.5, 0.0, "linear"), key(1.5, -20.0, "hold"), key(2.0, -96.0, "linear")],
        outer: vec![Envelope { level: 0.5, ..Default::default() }],
        ..whole(3.0)
    };
    let got = mixed(&plan_of(&dir, "0.8", 3, vec![sound]), &dir);
    let at = |t: f64| got[(t * 48000.0) as usize];
    for (t, want) in [(0.25, 0.4), (1.0, 0.4 * 10f64.powf(-0.5)), (1.75, 0.04), (2.5, 0.0)] {
        assert!((at(t) - want).abs() < 1e-4, "at {t}: {} instead of {want}", at(t));
    }
}

#[test]
fn an_eq_section_has_its_gain() {
    let dir = scratch("eq");
    // A 1 kHz high pass (RBJ, Q 0.707) at 250 Hz: -24.1 dB.
    let w = std::f64::consts::TAU * 1000.0 / 48000.0;
    let (cos, alpha) = (w.cos(), w.sin() / std::f64::consts::SQRT_2);
    let a0 = 1.0 + alpha;
    let high = [(1.0 + cos) / 2.0 / a0, -(1.0 + cos) / a0, (1.0 + cos) / 2.0 / a0, -2.0 * cos / a0, (1.0 - alpha) / a0];
    let got = mixed(&plan_of(&dir, "0.5*sin(250*2*PI*t)", 1, vec![Sound { eq: vec![high], ..whole(1.0) }]), &dir);
    let most = got[24_000..].iter().fold(0.0f64, |m, x| m.max(x.abs()));
    let db = 20.0 * (most / 0.5).log10();
    assert!((db + 24.1).abs() < 0.2, "{db} dB");
}

/// Mixes the plan in the file SEENDER_SOUND_PLAN into sound.raw beside it.
#[test]
#[ignore]
fn mixes_a_plan_file() {
    let file = PathBuf::from(std::env::var_os("SEENDER_SOUND_PLAN").expect("SEENDER_SOUND_PLAN"));
    let plan: Plan = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    let dir = file.parent().unwrap();
    let all: Vec<Facts> = plan.files.iter().map(|f| facts(&f.path).unwrap()).collect();
    mix_sound(&plan, &all, dir, &AtomicBool::new(false), &|_, _| {}).unwrap();
}
