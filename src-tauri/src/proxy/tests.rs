use super::*;

struct Dir(PathBuf);
impl Dir {
    fn new(name: &str) -> Dir {
        let dir = std::env::temp_dir().join(format!("seender-proxy-{name}-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        Dir(dir)
    }
}
impl Drop for Dir { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }

fn ffmpeg(args: &[&str], out: &Path) {
    let status = Command::new("ffmpeg").args(["-v", "error", "-y"]).args(args).arg(out).status().unwrap();
    assert!(status.success(), "ffmpeg {args:?}");
}

fn probe(path: &Path, entries: &str) -> String {
    let out = Command::new("ffprobe").args(["-v", "error", "-select_streams", "v:0", "-show_entries", entries, "-of", "csv=p=0"]).arg(path).output().unwrap();
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// The time of every frame, and which are key frames.
fn frames(path: &Path) -> Vec<(f64, bool)> {
    probe(path, "packet=pts_time,flags").lines().map(|l| {
        let mut parts = l.split(',');
        (parts.next().unwrap().parse().unwrap(), parts.next().unwrap().starts_with('K'))
    }).collect()
}

/// The picture on screen at `at` seconds, small and grey.
fn picture(path: &Path, at: f64) -> Vec<u8> {
    let out = Command::new("ffmpeg").args(["-v", "error", "-ss", &format!("{at:.4}"), "-i"]).arg(path)
        .args(["-frames:v", "1", "-vf", "extractplanes=y,scale=160:90:flags=area", "-f", "rawvideo", "-"]).output().unwrap();
    out.stdout
}
fn apart(a: &[u8], b: &[u8]) -> f64 {
    assert_eq!(a.len(), b.len());
    a.iter().zip(b).map(|(x, y)| f64::from(x.abs_diff(*y))).sum::<f64>() / a.len() as f64
}

fn light(source: &Path, dir: &Path, encoders: &[Encoder]) -> PathBuf {
    let dest = dir.join("copy.mp4");
    make(source, &dest, encoders, &Job::default(), &AtomicBool::new(false), &|_| {}).unwrap();
    assert!(!dest.with_extension("part").exists());
    dest
}

#[test]
fn every_frame_keeps_its_time() {
    let dir = Dir::new("time");
    let source = dir.0.join("big.mp4");
    // testsrc2 draws the time in the picture, so a frame out of place shows. The sound starts with the picture.
    ffmpeg(&["-f", "lavfi", "-i", "testsrc2=size=2560x1440:rate=30000/1001:duration=3", "-f", "lavfi", "-i", "sine=duration=3",
        "-c:v", "libx264", "-preset", "ultrafast", "-g", "90", "-pix_fmt", "yuv420p", "-c:a", "aac"], &source);
    for encoders in [&[Encoder::X264][..], &[Encoder::Nvenc, Encoder::Vaapi, Encoder::X264][..]] {
        let copy = light(&source, &dir.0, encoders);
        assert_eq!(probe(&copy, "stream=codec_name,width,height,pix_fmt,r_frame_rate"), "h264,1280,720,yuv420p,30000/1001");
        let (was, now) = (frames(&source), frames(&copy));
        assert_eq!(was.len(), now.len());
        for (a, b) in was.iter().zip(&now) { assert!((a.0 - b.0).abs() < 1e-4, "{} became {}", a.0, b.0) }
        let keys: Vec<usize> = now.iter().enumerate().filter(|(_, f)| f.1).map(|(i, _)| i).collect();
        assert!(keys.windows(2).all(|w| w[1] - w[0] <= 15) && now.len() - keys.last().unwrap() <= 15, "key frames at {keys:?}");
        for at in [0.0, 0.5, 1.234, 2.7] {
            let original = picture(&source, at);
            let off = apart(&original, &picture(&copy, at));
            // And it is nearer than the frame next to it.
            assert!(off < 3.0 && off < apart(&original, &picture(&copy, at + 0.2)), "at {at}: {off}");
        }
    }
}

#[test]
fn late_picture_uneven_frames_and_a_turned_phone_video() {
    let dir = Dir::new("shape");
    let base = dir.0.join("base.mp4");
    // Frames of uneven length, and the picture starting half a second after the sound.
    ffmpeg(&["-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30:duration=2", "-f", "lavfi", "-i", "sine=duration=3",
        "-vf", "select='not(mod(n,3))+lt(n,20)',setpts=PTS+0.5/TB", "-fps_mode", "passthrough", "-c:v", "libx264", "-preset", "ultrafast",
        "-bf", "0", "-c:a", "aac"], &base);
    let copy = light(&base, &dir.0, &[Encoder::X264]);
    let (was, now) = (frames(&base), frames(&copy));
    assert_eq!(was.len(), now.len());
    for (a, b) in was.iter().zip(&now) { assert!((a.0 - b.0).abs() < 1e-4, "{} became {}", a.0, b.0) }

    let turned = dir.0.join("turned.mp4");
    ffmpeg(&["-display_rotation", "90", "-i", base.to_str().unwrap(), "-c", "copy"], &turned);
    let copy = light(&turned, &dir.0, &[Encoder::X264]);
    assert_eq!(probe(&copy, "stream=width,height"), "720,1280");
    assert_eq!(probe(&copy, "stream_side_data=rotation"), "");
}

#[test]
fn hdr_becomes_normal_colours() {
    let dir = Dir::new("hdr");
    let source = dir.0.join("hdr.mp4");
    ffmpeg(&["-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30:duration=1", "-vf",
        "format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc",
        "-c:v", "libx264", "-preset", "ultrafast"], &source);
    let copy = light(&source, &dir.0, &[Encoder::X264]);
    assert_eq!(probe(&copy, "stream=pix_fmt,color_space,color_transfer,color_primaries"), "yuv420p,bt709,bt709,bt709");
}

#[test]
fn cancel_and_a_broken_file_leave_nothing() {
    let dir = Dir::new("cancel");
    let source = dir.0.join("big.mp4");
    ffmpeg(&["-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30:duration=2", "-c:v", "libx264", "-preset", "ultrafast"], &source);
    let dest = dir.0.join("copy.mp4");
    let job = Job::default();
    job.cancel.store(true, Ordering::SeqCst);
    assert_eq!(make(&source, &dest, &[Encoder::X264], &job, &AtomicBool::new(false), &|_| {}).unwrap_err(), CANCELLED);
    let broken = dir.0.join("broken.mp4");
    fs::write(&broken, "not a video").unwrap();
    assert!(make(&broken, &dest, &[Encoder::X264], &Job::default(), &AtomicBool::new(false), &|_| {}).is_err());
    assert!(!dest.exists() && !dest.with_extension("part").exists());
}
