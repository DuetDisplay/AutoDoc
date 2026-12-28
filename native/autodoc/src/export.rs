use crate::library::{Meeting, Row, clock};
use anyhow::{Context, Result};
use krilla::{
    Document,
    geom::Point,
    page::PageSettings,
    text::{Font, TextDirection},
};
use std::{
    io::{Seek, Write},
    path::Path,
};
use zip::{ZipWriter, write::SimpleFileOptions};

pub fn text(m: &Meeting, rows: &[Row], markdown: bool) -> String {
    let mut out = format!(
        "{}{}\n{}\n\n",
        if markdown { "# " } else { "" },
        m.title,
        m.date()
    );
    for r in rows {
        if markdown {
            out.push_str("## ");
        }
        out.push_str(&r.heading);
        if let Some(ms) = r.time {
            out.push_str(&format!("  [{}]", clock(ms)));
        }
        out.push('\n');
        out.push_str(&r.text);
        out.push_str("\n\n");
    }
    out
}

pub fn save(path: &Path, format: &str, m: &Meeting, rows: &[Row]) -> Result<()> {
    let mut output = tempfile::NamedTempFile::new_in(path.parent().context("Select a directory")?)?;
    let text = text(m, rows, format == "md");
    match format {
        "docx" => word(&mut output, &text)?,
        "pdf" => output.write_all(&pdf(&text)?)?,
        _ => output.write_all(text.as_bytes())?,
    }
    output.as_file().sync_all()?;
    output.persist(path)?;
    Ok(())
}

fn word(out: impl Write + Seek, text: &str) -> Result<()> {
    let mut zip = ZipWriter::new(out);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    zip.start_file("[Content_Types].xml", options)?;
    zip.write_all(br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#)?;
    zip.start_file("_rels/.rels", options)?;
    zip.write_all(br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#)?;
    zip.start_file("word/document.xml", options)?;
    zip.write_all(br#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#)?;
    for (i, line) in text.lines().enumerate() {
        let escaped: String = line.chars().filter(|c| !c.is_control()).collect();
        let escaped = escaped
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        let style = if i == 0 {
            r#"<w:rPr><w:b/><w:sz w:val="34"/></w:rPr>"#
        } else {
            ""
        };
        write!(
            zip,
            r#"<w:p><w:r>{style}<w:t xml:space="preserve">{escaped}</w:t></w:r></w:p>"#
        )?;
    }
    zip.write_all(b"</w:body></w:document>")?;
    zip.finish()?;
    Ok(())
}

fn pdf(text: &str) -> Result<Vec<u8>> {
    let file = std::env::var_os("AUTODOC_PDF_FONT").unwrap_or_else(|| {
        if cfg!(windows) {
            r"C:\Windows\Fonts\segoeui.ttf".into()
        } else {
            "/System/Library/Fonts/Supplemental/Arial.ttf".into()
        }
    });
    let bytes = std::fs::read(file).context("Set AUTODOC_PDF_FONT to a TrueType font")?;
    let face = ttf_parser::Face::parse(&bytes, 0)
        .ok()
        .context("Unsupported PDF font")?;
    let mut lines = Vec::new();
    for (i, line) in text.lines().enumerate() {
        let size = if i == 0 { 18.0 } else { 11.0 };
        let mut current = String::new();
        let mut width = 0.0;
        for c in line.chars().filter(|c| !c.is_control()) {
            let glyph = face
                .glyph_index(c)
                .context("Missing character. Choose another AUTODOC_PDF_FONT.")?;
            let advance = face.glyph_hor_advance(glyph).unwrap_or_default() as f32 * size
                / face.units_per_em() as f32;
            if width + advance > 510.0 {
                lines.push((std::mem::take(&mut current), size));
                width = 0.0;
            }
            width += advance;
            current.push(c);
        }
        lines.push((current, size));
    }
    let font = Font::new(bytes.into(), 0).context("Cannot embed PDF font")?;
    let mut doc = Document::new();
    for chunk in lines.chunks(39) {
        let mut page = doc.start_page_with(PageSettings::from_wh(612.0, 792.0).unwrap());
        let mut surface = page.surface();
        for (i, (line, size)) in chunk.iter().enumerate() {
            if !line.is_empty() {
                surface.draw_text(
                    Point::from_xy(48.0, 58.0 + i as f32 * 18.0),
                    font.clone(),
                    *size,
                    line,
                    false,
                    TextDirection::Auto,
                );
            }
        }
        surface.finish();
        page.finish();
    }
    doc.finish()
        .map_err(|_| anyhow::anyhow!("PDF generation failed"))
}
