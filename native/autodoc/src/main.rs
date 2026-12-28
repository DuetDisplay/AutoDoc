mod calendar;
mod export;
mod library;
mod media;
mod processing;
mod store;
#[cfg(test)]
mod tests;
mod ui;

use anyhow::{Context as _, Result};
use gpui::{
    Application, Bounds, TitlebarOptions, WindowBounds, WindowOptions, prelude::*, px, size,
};
use gpui_component::Root;
use library::Library;
use std::{env, path::PathBuf, time::Instant};

fn main() -> Result<()> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let (profile, read_only) = match args.as_slice() {
        [] => (
            directories::BaseDirs::new()
                .context("Missing data directory")?
                .data_dir()
                .join("AutoDoc Native"),
            false,
        ),
        [flag, path] if flag == "--read-only" => (PathBuf::from(path), true),
        [flag, path, term] if flag == "--benchmark" => {
            let start = Instant::now();
            let library = Library::open(&PathBuf::from(path), true)?;
            let (meetings, skipped) = library.list()?;
            let list = start.elapsed();
            let hits = library::search(&library, &meetings, &term.to_string_lossy(), || false);
            println!(
                "meetings={} skipped={} hits={} inventory={list:?} search={:?}",
                meetings.len(),
                skipped,
                hits.len(),
                start.elapsed() - list
            );
            return Ok(());
        }
        _ => anyhow::bail!("Usage: autodoc [--read-only PROFILE | --benchmark PROFILE QUERY]"),
    };
    let lib = Library::open(&profile, read_only)?;
    let lock = if !read_only {
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(profile.join("native.lock"))?;
        file.try_lock()
            .context("AutoDoc Native is already running")?;
        Some(file)
    } else {
        None
    };
    Application::new()
        .with_assets(gpui_component_assets::Assets)
        .run(move |cx| {
            gpui_component::init(cx);
            cx.on_window_closed(|cx| {
                if cx.windows().is_empty() {
                    cx.quit()
                }
            })
            .detach();
            let bounds = Bounds::centered(None, size(px(1120.), px(760.)), cx);
            cx.open_window(
                WindowOptions {
                    titlebar: Some(TitlebarOptions {
                        title: Some("AutoDoc Native".into()),
                        ..Default::default()
                    }),
                    window_bounds: Some(WindowBounds::Windowed(bounds)),
                    window_min_size: Some(size(px(880.), px(610.))),
                    ..Default::default()
                },
                move |w, cx| {
                    let workspace = cx.new(|cx| ui::Workspace::new(lib, w, cx));
                    cx.new(|cx| Root::new(workspace, w, cx))
                },
            )
            .expect("Cannot open the AutoDoc window");
            cx.activate(true);
        });
    drop(lock);
    Ok(())
}
