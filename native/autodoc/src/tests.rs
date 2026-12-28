use super::{export, library::*, store::Store};
use anyhow::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{fs, io::Read};
use tempfile::TempDir;

#[test]
fn node_ciphertext_and_filename_binding() -> Result<()> {
    let root = TempDir::new()?;
    let store = Store::fixture();
    // Node createCipheriv('aes-256-gcm', Buffer.alloc(32, 7), Buffer.alloc(12, 9)).
    let bytes =
        STANDARD.decode("QURPQwkJCQkJCQkJCQkJCVl4zSrrG7E4xOT8h0LWBQJcp/D9ypykQ5pArVGentatsZIe")?;
    let path = root.path().join("metadata.json");
    fs::write(&path, &bytes)?;
    assert_eq!(store.read::<Value>(&path)?, json!({"title":"fixture"}));
    let other = root.path().join("transcript.json");
    fs::write(&other, &bytes)?;
    assert!(store.read::<Value>(&other).is_err());
    fs::write(&path, &bytes[..31])?;
    assert!(store.read::<Value>(&path).is_err());
    let media = STANDARD
        .decode("QURPQwEJCQkJCQkJCQkJCQm+qGpt9akRmEcgb6ZnAUE8UODm+ZODuA/UCq5Mj4mOsrHUCpI=")?;
    let mut output = Vec::new();
    store.decrypt_media(media.as_slice(), &mut output)?;
    assert_eq!(output, b"webm-synthetic-media");
    Ok(())
}

#[test]
fn media_handles_short_reads_and_authenticates_each_block() -> Result<()> {
    struct Short<'a>(&'a [u8]);
    impl Read for Short<'_> {
        fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
            let n = b.len().min(511);
            self.0.read(&mut b[..n])
        }
    }
    let store = Store::fixture();
    for size in [1, 65535, 65536, 65537, 131072, 150000] {
        let bytes = vec![45u8; size];
        let mut enc = Vec::new();
        assert_eq!(store.encrypt_media(Short(&bytes), &mut enc)?, size as u64);
        assert_eq!(enc.len(), 17 + size + 16 * size.div_ceil(65536));
        let mut output = Vec::new();
        store.decrypt_media(Short(&enc), &mut output)?;
        assert_eq!(bytes, output);
        *enc.last_mut().unwrap() ^= 1;
        output.clear();
        assert!(store.decrypt_media(Short(&enc), &mut output).is_err());
        assert_eq!(output.len(), (size - 1) / 65536 * 65536);
    }
    Ok(())
}

#[cfg(windows)]
#[test]
fn dpapi_reopen_and_missing_key_fail_closed() -> Result<()> {
    let dir = TempDir::new()?;
    let lib = Library::open(dir.path(), false)?;
    let path = lib.root.join("metadata.json");
    lib.store.write(&path, &json!({"title":"local"}))?;
    let reopened = Library::open(dir.path(), true)?;
    assert_eq!(reopened.store.read::<Value>(&path)?["title"], "local");
    assert!(reopened.store.write(&path, &Value::Null).is_err());
    fs::remove_file(dir.path().join("autodoc-encryption.json"))?;
    assert!(Library::open(dir.path(), false).is_err());
    Ok(())
}

fn fixture() -> Result<(TempDir, Library, Meeting)> {
    let d = TempDir::new()?;
    let lib = Library {
        store: Store::fixture(),
        root: d.path().into(),
    };
    let path = lib.root.join("a");
    fs::create_dir(&path)?;
    lib.store.write(&path.join("metadata.json"),&json!({"startedAt":1000,"durationSeconds":20,"calendarTitle":"Event","sourceName":"Call","customTitle":"Title"}))?;
    lib.store.write(&path.join("transcript.json"),&json!([{"id":"line","meetingId":"a","text":"The CAFÉ & plans <2026>","speaker":"Me","confidence":-1,"startMs":1500,"endMs":2600}]))?;
    let (mut list, skipped) = lib.list()?;
    assert_eq!(skipped, 0);
    Ok((d, lib, list.remove(0)))
}

#[test]
fn inventory_title_precedence_and_unreadable_entries() -> Result<()> {
    let (_d, lib, m) = fixture()?;
    assert_eq!(m.title, "Title");
    let second = lib.root.join("b");
    fs::create_dir(&second)?;
    fs::write(second.join("metadata.json"),br#"{"startedAt":2000,"calendarEventId":null,"calendarTitle":"Ignored","sourceName":"Window"}"#)?;
    fs::create_dir(lib.root.join("unreadable"))?;
    let (meetings, skipped) = lib.list()?;
    assert_eq!(skipped, 1);
    assert_eq!(meetings[0].title, "Window");
    assert_eq!(meetings[1].title, "Title");
    Ok(())
}

#[test]
fn v2_edit_round_trip_and_conflict() -> Result<()> {
    let (_d, lib, m) = fixture()?;
    lib.save(&m, &Edit::Append, "first", None)?;
    let doc = lib.load(&m);
    let edit = doc.notes[0].edit.as_ref().unwrap();
    assert_eq!(doc.notes[0].text, "first");
    lib.save(&m, edit, "second", doc.revision.as_deref())?;
    assert!(
        lib.save(&m, edit, "stale", doc.revision.as_deref())
            .is_err()
    );
    assert_eq!(lib.load(&m).notes[0].text, "second");
    let value: Value = lib.store.read(&m.path.join("notes.json"))?;
    assert_eq!(value["keyTakeaways"][0]["provenance"], "user-edited");
    assert_eq!(value["revision"], revision(&value));
    Ok(())
}

#[test]
fn legacy_never_replaces_broken_v2() -> Result<()> {
    let (_d, lib, m) = fixture()?;
    lib.store.write(
        &m.path.join("segments.json"),
        &json!({"discussion":[{"title":"Detail","content":"Old","sourceStartMs":3100}]}),
    )?;
    assert_eq!(lib.load(&m).notes[0].time, Some(3100));
    assert!(lib.save(&m, &Edit::Append, "new", None).is_err());
    fs::write(m.path.join("notes.json"), b"ADOC")?;
    let doc = lib.load(&m);
    assert!(doc.notes.is_empty());
    assert!(!doc.warning.is_empty());
    assert_eq!(doc.transcript.len(), 1);
    Ok(())
}

#[test]
fn unicode_search_timestamp_speaker_and_cancel() -> Result<()> {
    let (_d, lib, m) = fixture()?;
    lib.save(&m, &Edit::Speaker("Me".into()), "Avery", None)?;
    let list = [m];
    let hits = search(&lib, &list, "avery Cafe\u{301} plans", || false);
    assert_eq!(hits.len(), 1);
    assert!(hits[0].transcript);
    assert_eq!(lib.load(&list[0]).transcript[hits[0].row].time, Some(1500));
    assert!(search(&lib, &list, "Title", || true).is_empty());
    assert_eq!(search(&lib, &list, "Ｔｉｔｌｅ", || false).len(), 1);
    assert_eq!(clock(3601000), "01:00:01");
    Ok(())
}

#[test]
fn exports_preserve_text_and_escape_word_xml() -> Result<()> {
    let (dir, lib, m) = fixture()?;
    let rows = lib.load(&m).transcript;
    let md = export::text(&m, &rows, true);
    assert!(md.contains("## Me  [00:00:01]"));
    let file = dir.path().join("report.docx");
    export::save(&file, "docx", &m, &rows)?;
    let mut archive = zip::ZipArchive::new(fs::File::open(file)?)?;
    let mut xml = String::new();
    archive
        .by_name("word/document.xml")?
        .read_to_string(&mut xml)?;
    assert!(xml.contains("CAFÉ &amp; plans &lt;2026&gt;"));
    #[cfg(any(windows, target_os = "macos"))]
    {
        let file = dir.path().join("report.pdf");
        export::save(&file, "pdf", &m, &rows)?;
        assert!(fs::read(file)?.starts_with(b"%PDF-"));
    }
    Ok(())
}

#[test]
fn read_only_and_changed_recordings_refuse_removal() -> Result<()> {
    let (_dir, mut lib, mut m) = fixture()?;
    lib.store.read_only = true;
    assert!(lib.trash(&m).is_err());
    assert!(lib.save(&m, &Edit::Title, "changed", None).is_err());
    lib.store.read_only = false;
    m.started += 1;
    assert!(lib.trash(&m).is_err());
    assert_eq!(lib.list()?.0[0].title, "Title");
    Ok(())
}
