use crate::exif_tiff::parse_exif_payload;
use crate::model::MetadataReport;
use crate::xmp_iptc::{detect_ai_markers, parse_xmp_packet};

pub const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

pub fn inspect_png(data: &[u8], report: &mut MetadataReport) {
    if data.len() < 8 || &data[0..8] != PNG_SIGNATURE {
        return;
    }

    let mut pos = 8;
    while pos + 12 <= data.len() {
        let len = u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        let chunk_type = &data[pos + 4..pos + 8];
        let payload_start = pos + 8;
        let Some(payload) = data.get(payload_start..payload_start.saturating_add(len)) else {
            break;
        };
        let total_chunk_bytes = 12 + len;

        match chunk_type {
            b"eXIf" => {
                report.add_segment("eXIf", total_chunk_bytes);
                parse_exif_payload(payload, "PNG eXIf", report);
            }
            b"tEXt" => {
                report.add_segment("tEXt", total_chunk_bytes);
                inspect_png_text(payload, "PNG tEXt", report);
            }
            b"iTXt" => {
                report.add_segment("iTXt", total_chunk_bytes);
                inspect_png_itxt(payload, report);
            }
            b"zTXt" => {
                report.add_segment("zTXt", total_chunk_bytes);
                if let Some(null_idx) = payload.iter().position(|&b| b == 0) {
                    let key = String::from_utf8_lossy(&payload[..null_idx]).to_string();
                    detect_ai_markers(&key, "PNG zTXt", report);
                    report.add_tag(
                        "other",
                        "PNG zTXt",
                        &key,
                        &format!("Compressed text ({len} bytes)"),
                    );
                }
            }
            b"tIME" => {
                report.add_segment("tIME", total_chunk_bytes);
                if payload.len() == 7 {
                    let year = u16::from_be_bytes([payload[0], payload[1]]);
                    let formatted = format!(
                        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
                        year, payload[2], payload[3], payload[4], payload[5], payload[6]
                    );
                    report.set_datetime_if_empty(&formatted);
                    report.add_tag("datetime", "PNG tIME", "LastModified", &formatted);
                }
            }
            b"caBX" => {
                report.add_segment("caBX (C2PA)", total_chunk_bytes);
                report.add_ai_tag("C2PA Content Credentials");
                report.add_tag("ai", "PNG caBX", "C2PA Manifest", &format!("{len} bytes"));
            }
            b"iCCP" => {
                report.has_icc_profile = true;
            }
            b"IEND" => break,
            _ => {}
        }

        pos = payload_start.saturating_add(len).saturating_add(4);
    }
}

pub fn strip_png(data: &[u8]) -> Result<Vec<u8>, String> {
    if data.len() < 8 || &data[0..8] != PNG_SIGNATURE {
        return Err("Invalid PNG signature".to_string());
    }

    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(PNG_SIGNATURE);

    let mut pos = 8;
    while pos + 12 <= data.len() {
        let len = u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        let chunk_type = &data[pos + 4..pos + 8];
        let chunk_end = pos.saturating_add(12).saturating_add(len);
        let Some(full_chunk) = data.get(pos..chunk_end) else {
            return Err("Truncated PNG chunk".to_string());
        };

        let should_strip = matches!(
            chunk_type,
            b"eXIf" | b"tEXt" | b"iTXt" | b"zTXt" | b"tIME" | b"caBX"
        );

        if !should_strip {
            out.extend_from_slice(full_chunk);
        }

        pos = chunk_end;
        if chunk_type == b"IEND" {
            break;
        }
    }

    Ok(out)
}

fn inspect_png_text(payload: &[u8], source: &str, report: &mut MetadataReport) {
    let Some(null_idx) = payload.iter().position(|&b| b == 0) else {
        return;
    };
    let key = String::from_utf8_lossy(&payload[..null_idx]).to_string();
    let val = String::from_utf8_lossy(&payload[null_idx + 1..]).to_string();
    classify_png_kv(&key, &val, source, report);
}

fn inspect_png_itxt(payload: &[u8], report: &mut MetadataReport) {
    let Some(null_idx) = payload.iter().position(|&b| b == 0) else {
        return;
    };
    let key = String::from_utf8_lossy(&payload[..null_idx]).to_string();
    let rest = &payload[null_idx + 1..];
    if rest.len() < 2 {
        return;
    }
    let comp_flag = rest[0];
    let after_flags = &rest[2..];
    // Skip language tag (\0) and translated keyword (\0)
    let Some(lang_end) = after_flags.iter().position(|&b| b == 0) else {
        return;
    };
    let after_lang = &after_flags[lang_end + 1..];
    let Some(trans_end) = after_lang.iter().position(|&b| b == 0) else {
        return;
    };
    let text_bytes = &after_lang[trans_end + 1..];
    if comp_flag == 1 {
        report.add_tag(
            "other",
            "PNG iTXt",
            &key,
            &format!("Compressed UTF-8 text ({} bytes)", text_bytes.len()),
        );
        return;
    }
    let val = String::from_utf8_lossy(text_bytes).to_string();
    classify_png_kv(&key, &val, "PNG iTXt", report);
}

fn classify_png_kv(key: &str, val: &str, source: &str, report: &mut MetadataReport) {
    let key_lower = key.to_ascii_lowercase();
    if key_lower.contains("xmp") || val.contains("<x:xmpmeta") {
        parse_xmp_packet(val, source, report);
        return;
    }
    if key_lower == "software" || key_lower == "creator" {
        report.set_software_if_empty(val);
        report.add_tag("software", source, key, val);
    } else if key_lower == "parameters"
        || key_lower == "prompt"
        || key_lower == "workflow"
        || key_lower.contains("generation")
    {
        report.add_ai_tag("AI Generation Prompt");
        report.add_tag("ai", source, key, val);
    } else if key_lower.contains("creation time") || key_lower.contains("date") {
        report.set_datetime_if_empty(val);
        report.add_tag("datetime", source, key, val);
    } else if key_lower == "author" || key_lower == "copyright" {
        report.add_tag("author", source, key, val);
    } else {
        report.add_tag("other", source, key, val);
    }
    detect_ai_markers(val, source, report);
}
