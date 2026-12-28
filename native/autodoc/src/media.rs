use crate::{
    library::{Library, Meeting},
    store::{Store, regular},
};
use anyhow::{Context, Result, bail, ensure};
use chrono::Utc;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde_json::json;
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use uuid::Uuid;

pub fn command(name: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(name);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

pub fn workdir() -> Result<tempfile::TempDir> {
    let dir = tempfile::Builder::new()
        .prefix("autodoc-native-")
        .tempdir()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700))?;
    }
    Ok(dir)
}

pub fn unpack(store: &Store, src: &Path, dest: &Path) -> Result<()> {
    store.decrypt_media(regular(src)?, File::create_new(dest)?)
}

pub fn play(lib: &Library, m: &Meeting, ms: u64) -> Result<()> {
    let dir = workdir()?;
    let mut ff = command("ffmpeg");
    ff.args(["-v", "error", "-nostdin"]);
    let mut audio = Vec::new();
    let mut video = false;
    let mut count = 0;
    for name in ["screen", "mic", "system", "audio"] {
        let src = m.path.join(format!("{name}.webm"));
        if !src.try_exists()? || (name == "audio" && !audio.is_empty()) {
            continue;
        }
        let file = dir.path().join(format!("{name}.webm"));
        unpack(&lib.store, &src, &file)?;
        ff.args([
            "-protocol_whitelist",
            "file",
            "-f",
            "matroska",
            "-ss",
            &format!("{:.3}", ms as f64 / 1000.),
            "-i",
        ])
        .arg(file);
        if name == "screen" {
            video = true;
        } else {
            audio.push(format!("[{count}:a]"));
        }
        count += 1;
    }
    ensure!(count > 0, "No media available");
    if video {
        ff.args(["-map", "0:v:0", "-c:v", "copy"]);
    }
    match audio.len() {
        0 => {
            ff.args(["-map", "0:a?"]);
        }
        1 => {
            ff.args(["-map", if video { "1:a" } else { "0:a" }]);
        }
        _ => {
            ff.args([
                "-filter_complex",
                &format!("{}amix=inputs=2[mix]", audio.join("")),
                "-map",
                "[mix]",
            ]);
        }
    }
    let mut decoder = ff
        .args(["-c:a", "pcm_s16le", "-f", "matroska", "pipe:1"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("Install FFmpeg for playback")?;
    let result = command("ffplay")
        .args([
            "-autoexit",
            "-loglevel",
            "error",
            "-window_title",
            "AutoDoc",
            "-i",
            "pipe:0",
        ])
        .stdin(decoder.stdout.take().unwrap())
        .stderr(Stdio::null())
        .status();
    let _ = decoder.kill();
    let _ = decoder.wait();
    ensure!(
        result.context("Install FFplay for playback")?.success(),
        "Playback failed"
    );
    Ok(())
}

struct Encoder {
    process: Child,
    writer: Option<JoinHandle<Result<u64>>>,
    audio: Option<(cpal::Stream, JoinHandle<std::io::Result<()>>)>,
    failed: Arc<AtomicBool>,
}

impl Encoder {
    fn spawn(store: Store, path: &Path, cmd: &mut Command) -> Result<Self> {
        let mut file = File::create_new(path)?;
        let mut process = cmd
            .args(["-f", "webm", "pipe:1"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .context("Install FFmpeg to record")?;
        let input = process.stdout.take().unwrap();
        let writer = thread::spawn(move || {
            let n = store.encrypt_media(input, &mut file)?;
            file.sync_all()?;
            Ok(n)
        });
        Ok(Self {
            process,
            writer: Some(writer),
            audio: None,
            failed: Arc::default(),
        })
    }

    fn sound(store: Store, path: &Path, system: bool) -> Result<Self> {
        let host = cpal::default_host();
        let device = if system {
            host.default_output_device()
        } else {
            host.default_input_device()
        }
        .context("Audio device unavailable")?;
        let format = if system {
            device.default_output_config()?
        } else {
            device.default_input_config()?
        };
        let raw = match format.sample_format() {
            cpal::SampleFormat::F32 => "f32le",
            cpal::SampleFormat::I16 => "s16le",
            cpal::SampleFormat::I32 => "s32le",
            _ => bail!("Unsupported audio format"),
        };
        let mut cmd = command("ffmpeg");
        cmd.args([
            "-v",
            "error",
            "-f",
            raw,
            "-ar",
            &format.sample_rate().0.to_string(),
            "-ac",
            &format.channels().to_string(),
            "-i",
            "pipe:0",
            "-ac",
            "1",
            "-c:a",
            "libopus",
            "-b:a",
            "64k",
        ]);
        let mut encoder = Self::spawn(store, path, &mut cmd)?;
        let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(64);
        let overflow = encoder.failed.clone();
        let error = encoder.failed.clone();
        let stream = device.build_input_stream_raw(
            &format.config(),
            format.sample_format(),
            move |data, _| {
                if tx.try_send(data.bytes().to_vec()).is_err() {
                    overflow.store(true, Ordering::Relaxed);
                }
            },
            move |_| error.store(true, Ordering::Relaxed),
            None,
        )?;
        let mut stdin = encoder.process.stdin.take().unwrap();
        let pump = thread::spawn(move || {
            for block in rx {
                stdin.write_all(&block)?;
            }
            Ok(())
        });
        stream.play()?;
        encoder.audio = Some((stream, pump));
        Ok(encoder)
    }

    fn stop_input(&mut self) -> Option<JoinHandle<std::io::Result<()>>> {
        if let Some((stream, pump)) = self.audio.take() {
            drop(stream);
            return Some(pump);
        } else if let Some(mut stdin) = self.process.stdin.take() {
            let _ = stdin.write_all(b"q\n");
        }
        None
    }

    fn finish(&mut self, pump: Option<JoinHandle<std::io::Result<()>>>) -> Result<()> {
        let deadline = Instant::now() + Duration::from_secs(12);
        while self.process.try_wait()?.is_none() {
            ensure!(Instant::now() < deadline, "Encoder timed out");
            thread::sleep(Duration::from_millis(30));
        }
        if let Some(pump) = pump {
            pump.join()
                .map_err(|_| anyhow::anyhow!("Audio pump stopped"))??;
        }
        let n = self
            .writer
            .take()
            .unwrap()
            .join()
            .map_err(|_| anyhow::anyhow!("Media writer stopped"))??;
        ensure!(
            self.process.wait()?.success() && n > 0 && !self.failed.load(Ordering::Relaxed),
            "A track was interrupted. Check your recording."
        );
        Ok(())
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
        self.audio.take();
        if let Some(writer) = self.writer.take() {
            let _ = writer.join();
        }
    }
}

pub struct Capture {
    pub started: Instant,
    pub stop: mpsc::Sender<()>,
    pub worker: JoinHandle<Result<PathBuf>>,
}

pub fn capture(
    lib: Library,
    screen: bool,
    system: bool,
    language: String,
    event: Option<crate::calendar::Event>,
) -> Capture {
    let (stop, shutdown) = mpsc::channel();
    let started = Instant::now();
    let worker = thread::spawn(move || {
        ensure!(!lib.store.read_only, "Read-only profile");
        let path = lib.root.join(Uuid::new_v4().to_string());
        fs::create_dir(&path)?;
        let start = Utc::now().timestamp_millis();
        let meta = |done: bool, end: i64| {
            lib.store.write(
                &path.join("metadata.json"),
                &json!({
                    "startedAt":start,"stoppedAt":end,"durationSeconds":(end-start)/1000,
                    "sourceName":if screen {"Screen recording"} else {"Audio recording"},
                    "calendarEventId":event.as_ref().map(|e|&e.id),
                    "calendarTitle":event.as_ref().map(|e|&e.title),
                    "isFinalizing":!done,"meetingLanguage":language
                }),
            )
        };
        meta(false, start)?;
        let mut tracks = vec![Encoder::sound(
            lib.store.clone(),
            &path.join("mic.webm"),
            false,
        )?];
        if system {
            tracks.push(Encoder::sound(
                lib.store.clone(),
                &path.join("system.webm"),
                true,
            )?);
        }
        if screen {
            let mut cmd = command("ffmpeg");
            #[cfg(windows)]
            cmd.args(["-f", "gdigrab", "-framerate", "12", "-i", "desktop"]);
            #[cfg(target_os = "macos")]
            cmd.args([
                "-f",
                "avfoundation",
                "-framerate",
                "12",
                "-i",
                "Capture screen 0:none",
            ]);
            cmd.args([
                "-an",
                "-c:v",
                "libvpx-vp9",
                "-deadline",
                "realtime",
                "-cpu-used",
                "8",
                "-threads",
                "4",
                "-b:v",
                "1500k",
                "-pix_fmt",
                "yuv420p",
            ]);
            tracks.push(Encoder::spawn(
                lib.store.clone(),
                &path.join("screen.webm"),
                &mut cmd,
            )?);
        }
        while let Err(mpsc::RecvTimeoutError::Timeout) =
            shutdown.recv_timeout(Duration::from_millis(250))
        {
            if tracks.iter_mut().any(|t| {
                t.failed.load(Ordering::Relaxed) || t.process.try_wait().ok().flatten().is_some()
            }) {
                break;
            }
        }
        // Stop all sources before waiting for a slow encoder to flush.
        let end = Utc::now().timestamp_millis();
        let pumps: Vec<_> = tracks.iter_mut().map(Encoder::stop_input).collect();
        let results: Vec<_> = tracks
            .iter_mut()
            .zip(pumps)
            .map(|(track, pump)| track.finish(pump))
            .collect();
        meta(true, end)?;
        for result in results {
            result?;
        }
        Ok(path)
    });
    Capture {
        started,
        stop,
        worker,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires ffmpeg and ffplay on PATH"]
    fn synthetic_recording_and_timestamp_playback() -> Result<()> {
        let dir = workdir()?;
        let lib = Library {
            root: dir.path().to_owned(),
            store: Store::fixture(),
        };
        let m = Meeting {
            path: lib.root.clone(),
            title: "Example".into(),
            started: 0,
            duration: 2,
            language: "en".into(),
        };
        for (name, filter, codec) in [
            ("mic", "sine=frequency=440:duration=2", "libopus"),
            ("system", "sine=frequency=220:duration=2", "libopus"),
            (
                "screen",
                "testsrc2=size=320x240:rate=12:duration=2",
                "libvpx-vp9",
            ),
        ] {
            let mut cmd = command("ffmpeg");
            cmd.args([
                "-nostdin", "-v", "error", "-f", "lavfi", "-i", filter, "-c", codec,
            ]);
            let path = m.path.join(format!("{name}.webm"));
            let mut track = Encoder::spawn(lib.store.clone(), &path, &mut cmd)?;
            let pump = track.stop_input();
            track.finish(pump)?;
            let bytes = fs::read(&path)?;
            assert!(bytes.starts_with(b"ADOC\x01"));
            let mut plaintext = vec![];
            lib.store.decrypt_media(&bytes[..], &mut plaintext)?;
            assert!(plaintext.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]));
        }
        play(&lib, &m, 1000)
    }
}
