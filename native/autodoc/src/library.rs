use crate::store::Store;
use anyhow::{Context, Result, ensure};
use chrono::{DateTime, Local};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};
use unicode_normalization::UnicodeNormalization;

#[derive(Clone)]
pub struct Library {
    pub store: Store,
    pub root: PathBuf,
}

#[derive(Clone)]
pub struct Meeting {
    pub path: PathBuf,
    pub title: String,
    pub started: i64,
    pub duration: u64,
    pub language: String,
}

impl Meeting {
    pub fn id(&self) -> &str {
        self.path.file_name().unwrap().to_str().unwrap()
    }
    pub fn date(&self) -> String {
        DateTime::from_timestamp_millis(self.started)
            .map(|t| {
                t.with_timezone(&Local)
                    .format("%b %e, %Y   %H:%M")
                    .to_string()
            })
            .unwrap_or_default()
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Speech {
    pub id: String,
    pub meeting_id: String,
    pub speaker: String,
    pub text: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub confidence: serde_json::Number,
}

#[derive(Default)]
pub struct Document {
    pub notes: Vec<Row>,
    pub transcript: Vec<Row>,
    pub warning: Vec<&'static str>,
    pub revision: Option<String>,
}

pub struct Row {
    pub heading: String,
    pub text: String,
    pub time: Option<u64>,
    pub edit: Option<Edit>,
}

#[derive(Clone)]
pub enum Edit {
    Title,
    Speaker(String),
    Note(String),
    Append,
}

pub fn clock(ms: u64) -> String {
    let s = ms / 1000;
    format!("{:02}:{:02}:{:02}", s / 3600, (s / 60) % 60, s % 60)
}

fn string(v: &Value) -> Option<&str> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty())
}
fn items(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

impl Library {
    pub fn trash(&self, m: &Meeting) -> Result<()> {
        ensure!(!self.store.read_only, "Read-only profile");
        ensure!(
            m.path.parent() == Some(&self.root) && m.path.symlink_metadata()?.is_dir(),
            "Invalid recording directory"
        );
        let meta: Value = self.store.read(&m.path.join("metadata.json"))?;
        ensure!(
            meta["startedAt"].as_i64() == Some(m.started),
            "Recording changed. Refresh the library."
        );
        trash::delete(&m.path)?;
        Ok(())
    }

    pub fn open(profile: &Path, read_only: bool) -> Result<Self> {
        let store = Store::open(profile, read_only)?;
        let root = profile.join("recordings");
        if !read_only {
            fs::create_dir_all(&root)?;
        }
        ensure!(
            root.symlink_metadata()?.is_dir(),
            "Missing recordings directory"
        );
        Ok(Self { store, root })
    }

    pub fn list(&self) -> Result<(Vec<Meeting>, usize)> {
        let mut meetings = Vec::new();
        let mut skipped = 0;
        for entry in fs::read_dir(&self.root)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() || entry.file_name().to_str().is_none() {
                continue;
            }
            let path = entry.path();
            let Ok(meta) = self.store.read::<Value>(&path.join("metadata.json")) else {
                skipped += 1;
                continue;
            };
            let calendar = if meta.get("calendarEventId") == Some(&Value::Null) {
                None
            } else {
                string(&meta["calendarTitle"])
            };
            let title = string(&meta["customTitle"])
                .or(calendar)
                .or_else(|| string(&meta["sourceName"]))
                .unwrap_or("Recording");
            meetings.push(Meeting {
                path,
                title: title.to_owned(),
                started: meta["startedAt"].as_i64().unwrap_or_default(),
                duration: meta["durationSeconds"].as_f64().unwrap_or_default() as u64,
                language: string(&meta["meetingLanguage"]).unwrap_or("en").to_owned(),
            });
        }
        meetings.sort_unstable_by_key(|m| std::cmp::Reverse(m.started));
        Ok((meetings, skipped))
    }

    fn optional(&self, m: &Meeting, file: &str) -> Result<Value> {
        let path = m.path.join(file);
        if path.try_exists()? {
            self.store.read(&path)
        } else {
            Ok(Value::Null)
        }
    }

    fn notes(&self, m: &Meeting, doc: &mut Document) -> Result<()> {
        if m.path.join("notes.json").try_exists()? {
            let v: Value = self.store.read(&m.path.join("notes.json"))?;
            ensure!(
                v["schemaVersion"] == 2
                    && v["meetingId"] == m.id()
                    && v["revision"] == revision(&v),
                "Invalid notes"
            );
            doc.revision = Some(v["revision"].as_str().unwrap().to_owned());
            let mut push = |name: &str, pointer: String| {
                let Some(b) = v.pointer(&pointer) else {
                    return;
                };
                let Some(text) = string(&b["text"]).or_else(|| string(&b["title"])) else {
                    return;
                };
                let heading = [
                    Some(name),
                    string(&b["title"]),
                    string(&b["owner"]),
                    string(&b["deadline"]),
                ]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join(" · ");
                doc.notes.push(Row {
                    heading,
                    text: text.into(),
                    time: b["sources"][0]["startMs"].as_u64(),
                    edit: Some(Edit::Note(pointer)),
                });
            };
            push("Summary", "/overview".into());
            for (i, _) in items(&v["keyTakeaways"]).iter().enumerate() {
                push("Key takeaway", format!("/keyTakeaways/{i}"));
            }
            for (i, s) in items(&v["sections"]).iter().enumerate() {
                let name = string(&s["title"]).unwrap_or("Topic");
                push(name, format!("/sections/{i}/summary"));
                for key in ["keyPoints", "supportingDetails"] {
                    for (j, _) in items(&s[key]).iter().enumerate() {
                        push(name, format!("/sections/{i}/{key}/{j}"));
                    }
                }
            }
            for (key, label) in [("decisions", "Decision"), ("nextSteps", "Next step")] {
                for (i, _) in items(&v[key]).iter().enumerate() {
                    push(label, format!("/{key}/{i}"));
                }
            }
        } else {
            let legacy = self.optional(m, "segments.json")?;
            for key in [
                "information",
                "discussion",
                "statusUpdates",
                "decisions",
                "actionItems",
            ] {
                for item in items(&legacy[key]) {
                    if let Some(text) = string(&item["content"]) {
                        doc.notes.push(Row {
                            heading: string(&item["title"]).unwrap_or(key).into(),
                            text: text.into(),
                            time: item["sourceStartMs"].as_u64(),
                            edit: None,
                        });
                    }
                }
            }
        }
        Ok(())
    }

    fn transcript(&self, m: &Meeting, doc: &mut Document) {
        let speakers = self.optional(m, "speakers.json").unwrap_or_else(|_| {
            doc.warning.push("Cannot read speaker names.");
            Value::Null
        });
        let path = m.path.join("transcript.json");
        if path.try_exists().unwrap_or(true) {
            match self.store.read::<Vec<Speech>>(&path) {
                Ok(rows) if rows.iter().all(|r| r.meeting_id == m.id()) => {
                    doc.transcript = rows
                        .into_iter()
                        .map(|r| Row {
                            heading: string(&speakers[&r.speaker]["label"])
                                .unwrap_or(&r.speaker)
                                .into(),
                            text: r.text,
                            time: Some(r.start_ms),
                            edit: Some(Edit::Speaker(r.speaker)),
                        })
                        .collect();
                }
                _ => doc.warning.push("Transcript is unreadable."),
            }
        }
    }

    pub fn load(&self, m: &Meeting) -> Document {
        let mut doc = Document::default();
        if self.notes(m, &mut doc).is_err() {
            doc.warning
                .push("Notes are unreadable or failed validation.");
        }
        self.transcript(m, &mut doc);
        doc
    }

    pub fn save(&self, m: &Meeting, edit: &Edit, text: &str, expected: Option<&str>) -> Result<()> {
        let text = text.trim();
        ensure!(!text.is_empty(), "Enter some text first");
        match edit {
            Edit::Title => {
                let path = m.path.join("metadata.json");
                let mut meta: Value = self.store.read(&path)?;
                meta["customTitle"] = json!(text);
                self.store.write(&path, &meta)
            }
            Edit::Speaker(id) => {
                let mut speakers = self.optional(m, "speakers.json")?;
                speakers[id]["label"] = json!(text);
                speakers[id]["customLabel"] = json!(true);
                self.store.write(&m.path.join("speakers.json"), &speakers)
            }
            Edit::Note(_) | Edit::Append => {
                let path = m.path.join("notes.json");
                let mut v = if path.try_exists()? {
                    let v: Value = self.store.read(&path)?;
                    ensure!(
                        v["meetingId"] == m.id()
                            && v["revision"] == revision(&v)
                            && v["revision"].as_str() == expected,
                        "Notes changed. Reload before editing."
                    );
                    v
                } else {
                    ensure!(
                        expected.is_none() && !m.path.join("segments.json").try_exists()?,
                        "Cannot replace existing notes"
                    );
                    let transcript = self.optional(m, "transcript.json")?;
                    new_notes(m.id(), &transcript)
                };
                if let Edit::Note(pointer) = edit {
                    let block = v.pointer_mut(pointer).context("Missing note")?;
                    block["text"] = json!(text);
                    block["provenance"] = json!("user-edited");
                } else {
                    v["keyTakeaways"]
                        .as_array_mut()
                        .context("Invalid notes")?
                        .push(note_item(text, json!([]), "user-created"));
                }
                v["revision"] = json!(revision(&v));
                self.store.write(&path, &v)
            }
        }
    }
}

pub fn note_item(text: &str, sources: Value, provenance: &str) -> Value {
    json!({"id":uuid::Uuid::new_v4().to_string(),"text":text,"sources":sources,"provenance":provenance,"topic":null,"title":null,"deadline":null,"owner":null})
}

pub fn new_notes(id: &str, transcript: &Value) -> Value {
    let mut labels: Vec<_> = items(transcript)
        .iter()
        .map(|r| json!({"id":r["id"],"confirmedSpeakerLabel":null}))
        .collect();
    labels.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    let source = digest(json!({"schemaVersion":1,"meetingId":id,"transcript":transcript}));
    let attribution = digest(json!({"schemaVersion":1,"meetingId":id,"labels":labels}));
    json!({"schemaVersion":2,"meetingId":id,"sourceTranscriptRevision":format!("transcript-sha256:{source}"),
        "sourceAttributionRevision":format!("notes-attribution-sha256:{attribution}"),
        "overview":null,"keyTakeaways":[],"sections":[],"decisions":[],"nextSteps":[]})
}

fn digest(mut value: Value) -> String {
    value.sort_all_objects();
    format!("{:x}", Sha256::digest(serde_json::to_vec(&value).unwrap()))
}

pub fn revision(v: &Value) -> String {
    let hash = digest(
        json!({"schemaVersion":2,"meetingId":v["meetingId"],"sourceTranscriptRevision":v["sourceTranscriptRevision"],
        "sourceAttributionRevision":v["sourceAttributionRevision"],"content":{"overview":v["overview"],"keyTakeaways":v["keyTakeaways"],
        "sections":v["sections"],"decisions":v["decisions"],"nextSteps":v["nextSteps"]}}),
    );
    format!("sha256:{hash}")
}

pub fn normalize(s: &str) -> String {
    if s.is_ascii() {
        return s
            .bytes()
            .map(|c| {
                if c.is_ascii_alphanumeric() {
                    c.to_ascii_lowercase() as char
                } else {
                    ' '
                }
            })
            .collect();
    }
    s.nfkc()
        .flat_map(char::to_lowercase)
        .map(|c| {
            if c.is_alphanumeric() || unicode_normalization::char::is_combining_mark(c) {
                c
            } else {
                ' '
            }
        })
        .collect()
}

pub struct Hit {
    pub index: usize,
    pub transcript: bool,
    pub row: usize,
    pub excerpt: String,
}

pub fn search(
    library: &Library,
    meetings: &[Meeting],
    query: &str,
    cancelled: impl Fn() -> bool,
) -> Vec<Hit> {
    let query = normalize(query);
    let terms: Vec<_> = query.split_whitespace().collect();
    let matches = |s: &str| {
        let haystack = normalize(s);
        terms.iter().all(|term| haystack.contains(term))
    };
    let mut hits = Vec::new();
    for (index, m) in meetings.iter().enumerate() {
        if cancelled() {
            break;
        }
        if terms.is_empty() || matches(&m.title) {
            hits.push(Hit {
                index,
                transcript: false,
                row: 0,
                excerpt: String::new(),
            });
            continue;
        }
        let mut doc = Document::default();
        for transcript in [false, true] {
            let rows = if transcript {
                library.transcript(m, &mut doc);
                &doc.transcript
            } else {
                let _ = library.notes(m, &mut doc);
                &doc.notes
            };
            if let Some((row, r)) = rows
                .iter()
                .enumerate()
                .find(|(_, r)| matches(&format!("{} {}", r.heading, r.text)))
            {
                hits.push(Hit {
                    index,
                    transcript,
                    row,
                    excerpt: r.text.chars().take(96).collect(),
                });
                break;
            }
        }
    }
    hits
}
