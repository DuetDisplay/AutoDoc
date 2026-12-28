#[cfg(windows)]
use crate::media::command;
use anyhow::{Context, Result, ensure};
use chrono::{DateTime, Local, Utc};
use serde::Deserialize;
use std::{
    io::Read,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    #[serde(rename = "eventIdentifier")]
    pub id: String,
    pub title: String,
    start_ms: i64,
    end_ms: i64,
    #[serde(default)]
    is_all_day: bool,
    status: Option<String>,
    current_user_status: Option<String>,
}

impl Event {
    pub fn label(&self) -> String {
        let time = DateTime::from_timestamp_millis(self.start_ms)
            .map(|d| d.with_timezone(&Local).format("%a %H:%M").to_string())
            .unwrap_or_default();
        format!("{time}   {}", self.title)
    }
}

fn select(mut events: Vec<Event>, now: i64) -> Vec<Event> {
    events.retain(|e| {
        !e.is_all_day
            && e.end_ms > now
            && e.start_ms < now + 86_400_000
            && e.status.as_deref() != Some("canceled")
            && e.current_user_status.as_deref() != Some("declined")
            && !e.id.is_empty()
            && !e.title.trim().is_empty()
    });
    events.sort_by_key(|e| e.start_ms);
    events.truncate(100);
    events
}

// Calendar helpers may block on an unresponsive calendar application. Drain the
// pipe concurrently and never include command output in diagnostics.
fn run(cmd: &mut Command, timeout: u64) -> Result<Vec<u8>> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("Calendar helper unavailable")?;
    let pipe = child.stdout.take().unwrap();
    let reader = thread::spawn(move || {
        let mut data = Vec::new();
        pipe.take(16 * 1024 * 1024).read_to_end(&mut data)?;
        Ok::<_, std::io::Error>(data)
    });
    let deadline = Instant::now() + Duration::from_secs(timeout);
    while child.try_wait()?.is_none() {
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!("Calendar application timed out");
        }
        thread::sleep(Duration::from_millis(50));
    }
    ensure!(
        child.wait()?.success(),
        "Check calendar access and that the calendar application is running"
    );
    Ok(reader
        .join()
        .map_err(|_| anyhow::anyhow!("Calendar read interrupted"))??)
}

#[cfg(windows)]
pub fn upcoming() -> Result<Vec<Event>> {
    // Attach only to an already-running classic Outlook instance. The script is
    // fixed and receives no arguments from the meeting or the user.
    let script = r#"
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$outlook=[Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application')
$items=$outlook.Session.GetDefaultFolder(9).Items
$items.Sort('[Start]', $false)
$items.IncludeRecurrences=$true
$from=(Get-Date).AddDays(-1).ToString('g')
$until=(Get-Date).AddDays(2).ToString('g')
$events=foreach($a in $items.Restrict("[Start] <= '$until' AND [End] >= '$from'")){
    if($a.Class -ne 26 -or $a.AllDayEvent -or $a.MeetingStatus -in 5,7 -or $a.ResponseStatus -eq 4){continue}
    [PSCustomObject]@{
        eventIdentifier=[string]$a.EntryID
        title=[string]$a.Subject
        startMs=([DateTimeOffset]$a.Start).ToUnixTimeMilliseconds()
        endMs=([DateTimeOffset]$a.End).ToUnixTimeMilliseconds()
    }
}
ConvertTo-Json -InputObject @($events) -Compress
"#;
    let data = run(
        command("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", script]),
        30,
    )?;
    Ok(select(
        serde_json::from_slice(&data)?,
        Utc::now().timestamp_millis(),
    ))
}

#[cfg(target_os = "macos")]
pub fn upcoming() -> Result<Vec<Event>> {
    use serde_json::Value;
    use std::path::Path;
    let helper = std::env::var_os("AUTODOC_MAC_CALENDAR_HELPER")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| {
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../mac-calendar-helper/bin/mac-calendar-helper")
        });
    let mut request = Command::new(&helper);
    let access: Value = serde_json::from_slice(&run(request.arg("request-access"), 180)?)?;
    ensure!(
        access["authorization"] == "full",
        "Allow Calendar access in System Settings"
    );
    let sources: Value =
        serde_json::from_slice(&run(Command::new(&helper).arg("list-calendars"), 15)?)?;
    let now = Utc::now().timestamp_millis();
    let mut cmd = Command::new(&helper);
    cmd.args([
        "events",
        "--start",
        &now.to_string(),
        "--end",
        &(now + 86_400_000).to_string(),
        "--max",
        "100",
    ]);
    let calendars = sources["calendars"]
        .as_array()
        .context("Missing calendars")?;
    if calendars.is_empty() {
        return Ok(Vec::new());
    }
    for source in calendars {
        cmd.arg("--calendar")
            .arg(source["id"].as_str().context("Missing calendar ID")?);
    }
    let mut result: Value = serde_json::from_slice(&run(&mut cmd, 20)?)?;
    Ok(select(
        serde_json::from_value(result["events"].take())?,
        now,
    ))
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn upcoming() -> Result<Vec<Event>> {
    anyhow::bail!("Calendar unavailable")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn excludes_declined_past_all_day_and_canceled() {
        let event = Event {
            id: "local".into(),
            title: "Planning".into(),
            start_ms: 70,
            end_ms: 100,
            is_all_day: false,
            status: None,
            current_user_status: None,
        };
        let events = vec![
            Event {
                is_all_day: true,
                ..event.clone()
            },
            Event {
                status: Some("canceled".into()),
                ..event.clone()
            },
            Event {
                current_user_status: Some("declined".into()),
                ..event.clone()
            },
            Event {
                end_ms: 80,
                ..event.clone()
            },
            event,
        ];
        assert_eq!(select(events, 80).len(), 1);
    }
}
