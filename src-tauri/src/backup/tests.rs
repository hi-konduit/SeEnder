//! Against a folder on this computer. Every test has its own rclone config, in which "gdrive" is an alias for a local
//! folder, so the same code path runs and the real Google Drive is never spoken to.
use std::{net::TcpListener, sync::{Arc, atomic::AtomicU8}};

use super::*;

struct World { root: PathBuf, engine: Engine }
impl Drop for World { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.root); } }

fn world(name: &str) -> World {
    let root = std::env::temp_dir().join(format!("seender-backup-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    for dir in ["drive", "proxies", "media", "state"] { fs::create_dir_all(root.join(dir)).unwrap(); }
    let config = root.join("rclone.conf");
    fs::write(&config, format!("[gdrive]\ntype = alias\nremote = {}\n\n[unreachable]\ntype = webdav\nurl = http://127.0.0.1:1\n", root.join("drive").display())).unwrap();
    let settings = Settings { enabled: true, confirmed: true, game_url: String::new(), ..Default::default() };
    assert_eq!(settings.remote, "gdrive:SeEnder");
    let engine = Engine { settings, state: root.join("state"), proxies: root.join("proxies"), media: root.join("media"), config: Some(config) };
    World { root, engine }
}

impl World {
    fn there(&self, path: &str) -> PathBuf { self.root.join("drive/SeEnder").join(path) }
    fn read(&self, path: &str) -> String { fs::read_to_string(self.there(path)).unwrap() }
    fn history(&self, id: &str) -> Vec<String> {
        let mut all: Vec<String> = fs::read_dir(self.there(&format!("{id}/history"))).into_iter().flatten().flatten()
            .map(|e| fs::read_to_string(e.path()).unwrap()).collect();
        all.sort();
        all
    }
    fn proxy(&self, asset: &str, bytes: usize) { fs::write(self.engine.proxies.join(format!("{asset}.mp4")), vec![7u8; bytes]).unwrap(); }
    fn run(&self, projects: &[Project]) -> Outcome { self.engine.run(projects, &AtomicBool::new(false), &|_| {}).unwrap() }
}

fn project(id: &str, version: &str, assets: &[&str]) -> Project {
    let map: serde_json::Map<String, Value> = assets.iter().map(|a| (a.to_string(), json!({}))).collect();
    Project {
        id: id.into(), name: "My: film / one".into(),
        json: json!({ "id": id, "name": "My: film / one", "version": version, "assets": map }).to_string(),
        xml: format!("<fcpxml>{version}</fcpxml>"),
        assets: assets.iter().map(|a| a.to_string()).collect(), originals: Vec::new(), replace: None,
    }
}

#[test]
fn first_upload_then_only_what_changed() {
    let w = world("first");
    w.proxy("a1", 3000);
    w.proxy("a2", 2000);
    let original = w.root.join("Holiday $(touch pwned) 'x'.mp4");
    fs::write(&original, [1; 500]).unwrap();
    let mut p = project("p1", "1", &["a1", "a2", "a3"]);
    let plan = w.engine.plan(std::slice::from_ref(&p)).unwrap();
    assert_eq!((plan.files, plan.bytes as usize), (4, 5000 + p.json.len() + p.xml.len()));
    assert!(!w.there("p1").exists(), "a dry run writes nothing");

    let out = w.run(std::slice::from_ref(&p));
    assert_eq!((out.uploaded, out.done.as_slice()), (4, &["p1".to_string()][..]));
    assert_eq!(w.read("p1/project.json"), p.json);
    assert_eq!(w.read("p1/My: film - one.fcpxml"), p.xml);
    assert_eq!(fs::metadata(w.there("proxies/a1.mp4")).unwrap().len(), 3000);
    assert!(!w.there("originals").exists());

    assert_eq!(w.run(std::slice::from_ref(&p)).uploaded, 0);
    w.proxy("a2", 2500);
    assert_eq!(w.run(std::slice::from_ref(&p)).uploaded, 1);
    p = project("p1", "2", &["a1", "a2"]);
    assert_eq!(w.run(std::slice::from_ref(&p)).uploaded, 2);
    assert_eq!(w.read("p1/project.json"), p.json);

    // Originals only when handed over, under their asset's id and own name.
    p.originals = vec![Original { asset_id: "a1".into(), name: original.file_name().unwrap().to_string_lossy().into(), path: original.clone() }];
    assert_eq!(w.run(std::slice::from_ref(&p)).uploaded, 1);
    assert_eq!(fs::read(w.there("originals/a1/Holiday $(touch pwned) 'x'.mp4")).unwrap(), [1; 500]);
    assert!(!Path::new("pwned").exists());
    assert_eq!(w.run(std::slice::from_ref(&p)).uploaded, 0);
    p.originals[0].name = "../../escape".into();
    assert!(w.engine.run(std::slice::from_ref(&p), &AtomicBool::new(false), &|_| {}).is_err());
}

/// Both computers change the project; this one finds out.
fn conflicted(w: &World) -> (Project, Conflict, String) {
    let mine = project("p1", "1", &[]);
    w.run(std::slice::from_ref(&mine));
    let theirs = project("p1", "theirs", &[]).json;
    fs::write(w.there("p1/project.json"), &theirs).unwrap();
    let mine = project("p1", "mine", &[]);
    let out = w.run(std::slice::from_ref(&mine));
    assert!(out.done.is_empty() && out.conflicts.len() == 1 && out.uploaded == 0, "{out:?}");
    assert_eq!(w.read("p1/project.json"), theirs, "nothing is overwritten");
    assert_eq!(w.engine.plan(std::slice::from_ref(&mine)).unwrap().conflicts.len(), 1);
    (mine, out.conflicts[0].clone(), theirs)
}

#[test]
fn conflict_keep_mine() {
    let w = world("mine");
    let (mut mine, conflict, theirs) = conflicted(&w);
    mine.replace = Some(conflict.hash);
    assert_eq!(w.run(std::slice::from_ref(&mine)).done, ["p1"]);
    assert_eq!(w.read("p1/project.json"), mine.json);
    assert_eq!(w.history("p1"), [theirs]);
}

#[test]
fn conflict_take_theirs() {
    let w = world("theirs");
    let (mine, _, theirs) = conflicted(&w);
    let got = w.engine.fetch("p1", Some(&mine.json), true).unwrap();
    assert_eq!(got.json, theirs);
    assert_eq!(w.history("p1"), [mine.json.clone()]);
    // Now theirs is what this computer has: a later change goes up without asking.
    let mut next = project("p1", "after", &[]);
    assert!(w.run(std::slice::from_ref(&next)).conflicts.is_empty());
    next.name = "x".into();
    assert_eq!(w.read("p1/project.json"), next.json);
}

#[test]
fn conflict_keep_both_and_history_holds_20() {
    let w = world("both");
    let (mine, _, theirs) = conflicted(&w);
    // Theirs stays where it is; mine goes up as a project of its own.
    let mut copy = mine.clone();
    copy.id = "p2".into();
    copy.json = copy.json.replace("\"p1\"", "\"p2\"");
    assert_eq!(w.engine.fetch("p1", None, true).unwrap().json, theirs);
    assert_eq!(w.run(std::slice::from_ref(&copy)).done, ["p2"]);
    assert_eq!((w.read("p1/project.json"), w.read("p2/project.json")), (theirs, copy.json));

    for i in 0..23 {
        w.engine.fetch("p1", Some(&format!("{i:02}")), false).unwrap();
        thread::sleep(Duration::from_millis(3));
    }
    assert_eq!(w.history("p1"), (3..23).map(|i| format!("{i:02}")).collect::<Vec<_>>());
}

/// A server that answers like the one on the gaming computer, switched by `state`: 1, 0, or 2 for no answer.
fn game(state: Arc<AtomicU8>) -> String {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/mc", server.local_addr().unwrap());
    thread::spawn(move || for stream in server.incoming() {
        let Ok(mut stream) = stream else { break };
        let state = state.load(Ordering::SeqCst);
        thread::spawn(move || {
            let _ = stream.read(&mut [0; 512]);
            if state > 1 { thread::sleep(Duration::from_secs(2)); return }
            let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: 1\r\nConnection: close\r\n\r\n{state}");
        });
    });
    url
}

#[test]
fn the_answers_of_the_game() {
    let state = Arc::new(AtomicU8::new(1));
    let url = game(state.clone());
    assert_eq!((ask(&url), limit_for(&url)), (Game::Playing, (SLOW, "game")));
    state.store(0, Ordering::SeqCst);
    assert_eq!((ask(&url), limit_for(&url)), (Game::Free, ("off", "")));
    state.store(2, Ordering::SeqCst);
    let began = Instant::now();
    assert_eq!(limit_for(&url), (SLOW, "unknown"));
    assert!(began.elapsed() < Duration::from_millis(900));
    assert_eq!(ask("http://127.0.0.1:1/mc"), Game::Unknown);
    assert_eq!(limit_for(""), ("off", ""));
}

#[test]
fn a_game_that_starts_slows_the_upload_that_is_running() {
    let mut w = world("limit");
    let state = Arc::new(AtomicU8::new(0));
    w.engine.settings.game_url = game(state.clone());
    w.proxy("big", 40_000_000);
    // Nothing running: full speed.
    let began = Instant::now();
    w.run(&[project("p0", "1", &["big"])]);
    let fast = began.elapsed();
    assert!(fast < Duration::from_secs(5), "{fast:?}");

    // Slow from the start, then a game ends, then one starts again.
    state.store(1, Ordering::SeqCst);
    w.proxy("big2", 40_000_000);
    let speeds: Mutex<Vec<(f64, u64, String)>> = Mutex::new(Vec::new());
    let cancel = AtomicBool::new(false);
    let began = Instant::now();
    thread::scope(|s| {
        s.spawn(|| {
            // Full speed until the file is well under way, then a game starts.
            thread::sleep(Duration::from_secs(14));
            cancel.store(true, Ordering::SeqCst);
        });
        let result = w.engine.run(&[project("p1", "1", &["big2"])], &cancel, &|step| {
            speeds.lock().unwrap().push((began.elapsed().as_secs_f64(), step.bytes_per_second, step.slow));
        });
        assert_eq!(result.unwrap_err(), STOPPED);
    });
    let speeds = speeds.into_inner().unwrap();
    let steady: Vec<u64> = speeds.iter().filter(|s| s.0 > 5.0 && s.1 > 0).map(|s| s.1).collect();
    let mean = steady.iter().sum::<u64>() / steady.len() as u64;
    println!("limited upload measured at {mean} B/s");
    assert!((1_200_000..=1_560_000).contains(&mean), "{mean}");
    assert!(speeds.iter().all(|s| s.2 == "game"));
}

#[test]
fn from_full_speed_to_slow_within_five_seconds() {
    let mut w = world("switch");
    let state = Arc::new(AtomicU8::new(0));
    w.engine.settings.game_url = game(state.clone());
    // Eight seconds of file at the slow speed even if most of it went fast; far more than a second at full speed.
    fs::File::create(w.engine.proxies.join("huge.mp4")).unwrap().set_len(6_000_000_000).unwrap();
    let speeds: Mutex<Vec<(f64, u64, String)>> = Mutex::new(Vec::new());
    let cancel = AtomicBool::new(false);
    let began = Instant::now();
    let switched = Mutex::new(0.0);
    thread::scope(|s| {
        s.spawn(|| {
            thread::sleep(Duration::from_millis(1500));
            *switched.lock().unwrap() = began.elapsed().as_secs_f64();
            state.store(1, Ordering::SeqCst);
            thread::sleep(Duration::from_secs(12));
            cancel.store(true, Ordering::SeqCst);
        });
        let result = w.engine.run(&[project("p1", "1", &["huge"])], &cancel, &|step| {
            speeds.lock().unwrap().push((began.elapsed().as_secs_f64(), step.bytes_per_second, step.slow));
        });
        assert_eq!(result.unwrap_err(), STOPPED);
    });
    let at = *switched.lock().unwrap();
    let speeds = speeds.into_inner().unwrap();
    let before = speeds.iter().filter(|s| s.0 < at).map(|s| s.1).max().unwrap();
    let told = speeds.iter().find(|s| s.2 == "game").expect("never slowed").0 - at;
    let after: Vec<u64> = speeds.iter().filter(|s| s.0 > at + 9.0).map(|s| s.1).collect();
    let mean = after.iter().sum::<u64>() / after.len() as u64;
    println!("full speed {before} B/s; slowed {told:.1} s after the game started; then {mean} B/s");
    assert!(before > 10_000_000 && told <= 5.0 && mean <= 1_560_000, "{before} {told} {mean}");
}

#[test]
fn stop_leaves_the_project_unsaved_there() {
    let mut w = world("cancel");
    w.engine.settings.game_url = "http://127.0.0.1:1/mc".into();
    w.proxy("a", 20_000_000);
    let cancel = AtomicBool::new(false);
    let result = thread::scope(|s| {
        s.spawn(|| { thread::sleep(Duration::from_secs(2)); cancel.store(true, Ordering::SeqCst); });
        w.engine.run(&[project("p1", "1", &["a"])], &cancel, &|_| {})
    });
    assert_eq!(result.unwrap_err(), STOPPED);
    assert!(!w.there("p1/project.json").exists());
    assert!(!w.there("proxies/a.mp4").exists(), "no half file is left under its name");
}

#[test]
fn restore_on_a_fresh_computer() {
    let w = world("restore");
    w.proxy("a1", 3000);
    let original = w.root.join("voice.wav");
    fs::write(&original, [3; 700]).unwrap();
    let mut p = project("p1", "1", &["a1", "a2"]);
    p.originals = vec![Original { asset_id: "a2".into(), name: "voice.wav".into(), path: original }];
    w.run(std::slice::from_ref(&p));

    let fresh = Engine {
        settings: w.engine.settings.clone(), state: w.root.join("state2"), proxies: w.root.join("proxies2"), media: w.root.join("media2"),
        config: w.engine.config.clone(),
    };
    let listed = fresh.list().unwrap();
    assert_eq!(listed.iter().map(|l| (l.id.as_str(), l.name.as_str())).collect::<Vec<_>>(), [("p1", "My: film / one")]);
    let got = fresh.fetch("p1", None, true).unwrap();
    assert_eq!((got.json.as_str(), got.proxies, got.originals.len()), (p.json.as_str(), 1, 1));
    assert_eq!(fs::read(fresh.proxies.join("a1.mp4")).unwrap().len(), 3000);
    let files = fresh.originals(&got.originals, &AtomicBool::new(false)).unwrap();
    assert_eq!(fs::read(&files[0].1).unwrap(), [3; 700]);
    assert!(files[0].1.starts_with(&fresh.media));
    // It is the same version: nothing to ask about.
    assert!(fresh.plan(std::slice::from_ref(&project("p1", "2", &["a1"]))).unwrap().conflicts.is_empty());
}

#[test]
fn no_internet_and_a_wrong_folder_say_why() {
    let mut w = world("offline");
    w.engine.settings.remote = "unreachable:SeEnder".into();
    let why = explain(w.engine.run(&[project("p1", "1", &[])], &AtomicBool::new(false), &|_| {}).unwrap_err());
    assert!(why.starts_with("offline: "), "{why}");
    w.engine.settings.remote = "nothing-like-this:x".into();
    let why = explain(w.engine.list().err().unwrap());
    assert!(!why.starts_with("offline: ") && why.contains("config"), "{why}");
}
