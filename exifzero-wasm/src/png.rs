use crate::exif_tiff::parse_exif_payload;
use crate::icc::{check_png_iccp, crc32_png, PngIccpCheck};
use crate::model::MetadataReport;
use crate::xmp_iptc::{detect_ai_markers, parse_xmp_packet};

pub const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const CANONICAL_IEND: [u8; 12] = [
    0x00, 0x00, 0x00, 0x00, b'I', b'E', b'N', b'D', 0xAE, 0x42, 0x60, 0x82,
];
const MAX_PNG_DECOMPRESS_BYTES: usize = 256 * 1024;

fn is_safe_preserved_png_chunk(chunk_type: &[u8], payload: &[u8]) -> bool {
    match chunk_type {
        b"IHDR" => payload.len() == 13,
        b"PLTE" => !payload.is_empty() && payload.len() <= 768 && payload.len() % 3 == 0,
        b"IDAT" => true,
        b"IEND" => payload.is_empty(),
        b"tRNS" => !payload.is_empty() && payload.len() <= 256,
        b"gAMA" => payload.len() == 4,
        b"cHRM" => payload.len() == 32,
        b"sRGB" => payload.len() == 1,
        b"sBIT" => (1..=4).contains(&payload.len()),
        b"cICP" => payload.len() == 4,
        b"mDCV" => payload.len() == 24,
        b"cLLI" => payload.len() == 8,
        b"pHYs" => payload.len() == 9,
        b"acTL" => payload.len() == 8,
        b"fcTL" => payload.len() == 26,
        b"fdAT" => payload.len() >= 4,
        _ => false,
    }
}

pub fn inspect_png(data: &[u8], report: &mut MetadataReport) {
    if data.len() < 8 || &data[0..8] != PNG_SIGNATURE {
        return;
    }

    let mut pos = 8usize;
    while pos <= data.len().saturating_sub(12) {
        let len = u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        let chunk_type = &data[pos + 4..pos + 8];
        let payload_start = pos + 8;
        let Some(payload_end) = payload_start.checked_add(len) else {
            break;
        };
        let Some(chunk_end) = payload_end.checked_add(4) else {
            break;
        };
        let Some(payload) = data.get(payload_start..payload_end) else {
            break;
        };
        if chunk_end > data.len() {
            break;
        }
        let total_chunk_bytes = 12usize.saturating_add(len);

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
                inspect_png_ztxt(payload, report);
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
                } else {
                    report.add_tag("datetime", "PNG tIME", "LastModified", &format!("{len} bytes"));
                }
            }
            b"caBX" => {
                report.add_segment("caBX (C2PA)", total_chunk_bytes);
                report.add_ai_tag("C2PA Content Credentials");
                report.add_tag("ai", "PNG caBX", "C2PA Manifest", &format!("{len} bytes"));
            }
            b"iCCP" => match check_png_iccp(payload) {
                PngIccpCheck::ValidClean => {
                    report.has_icc_profile = true;
                }
                PngIccpCheck::ValidNeedsRename { name, .. } => {
                    report.has_icc_profile = true;
                    report.add_segment("iCCP (Profile Name)", name.len());
                    report.add_tag("other", "PNG iCCP", "ICC Profile Name", &name);
                }
                PngIccpCheck::Invalid(reason) => {
                    report.add_segment("iCCP (Invalid)", total_chunk_bytes);
                    report.add_tag("other", "PNG iCCP", "Invalid / Spoofed iCCP", reason);
                }
            },
            b"IEND" => {
                if !payload.is_empty() {
                    report.add_segment("IEND (Covert Payload)", payload.len());
                    report.add_tag(
                        "other",
                        "PNG IEND",
                        "Non-empty IEND Payload",
                        &format!("{len} covert bytes"),
                    );
                }
                if chunk_end < data.len() {
                    let trailing = &data[chunk_end..];
                    report.add_segment("Trailing Data (Post-IEND)", trailing.len());
                    report.add_tag(
                        "other",
                        "Post-IEND",
                        "Trailing Data",
                        &format!("{} bytes appended after IEND", trailing.len()),
                    );
                    crate::scan_embedded_containers(trailing, "Post-IEND", report);
                }
                break;
            }
            b"IHDR" => {
                if payload.len() == 13 {
                    let w = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
                    let h = u32::from_be_bytes([payload[4], payload[5], payload[6], payload[7]]);
                    let bit_depth = payload[8];
                    let ctype = payload[9];
                    report.technical.width = Some(w);
                    report.technical.height = Some(h);
                    report.technical.bit_depth = Some(bit_depth);
                    report.technical.has_alpha = Some(ctype == 4 || ctype == 6);
                    report.technical.color_type = Some(match ctype {
                        0 => "Grayscale".to_string(),
                        2 => "RGB".to_string(),
                        3 => "Indexed".to_string(),
                        4 => "Grayscale + Alpha".to_string(),
                        6 => "RGBA".to_string(),
                        _ => format!("Type {ctype}"),
                    });
                    if report.technical.encoding.is_none() {
                        report.technical.encoding = Some("PNG Deflate".to_string());
                    }
                } else {
                    report.add_segment("IHDR (Invalid)", total_chunk_bytes);
                    report.add_tag("other", "PNG Chunk", "IHDR", "Malformed IHDR");
                }
            }
            b"pHYs" => {
                if payload.len() == 9 {
                    let ppu_x = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
                    let ppu_y = u32::from_be_bytes([payload[4], payload[5], payload[6], payload[7]]);
                    if payload[8] == 1 && ppu_x > 0 && ppu_y > 0 {
                        let dx = ((ppu_x as f64) / 39.3700787).round() as u32;
                        let dy = ((ppu_y as f64) / 39.3700787).round() as u32;
                        report.technical.dpi = Some(format!("{dx} × {dy} DPI"));
                    }
                } else {
                    report.add_segment("pHYs", total_chunk_bytes);
                    report.add_tag("other", "PNG Chunk", "pHYs", "Malformed pHYs");
                }
            }
            b"sRGB" => {
                if payload.len() == 1 {
                    report.technical.color_space = Some("sRGB".to_string());
                } else {
                    report.add_segment("sRGB", total_chunk_bytes);
                    report.add_tag("other", "PNG Chunk", "sRGB", "Malformed sRGB");
                }
            }
            b"gAMA" => {
                if payload.len() == 4 {
                    if report.technical.color_space.is_none() {
                        let gamma = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]])
                            as f64
                            / 100_000.0;
                        report.technical.color_space = Some(format!("Gamma {gamma:.4}"));
                    }
                } else {
                    report.add_segment("gAMA", total_chunk_bytes);
                    report.add_tag("other", "PNG Chunk", "gAMA", "Malformed gAMA");
                }
            }
            b"acTL" => {
                if payload.len() == 8 {
                    report.technical.is_animated = Some(true);
                    report.technical.encoding = Some("APNG".to_string());
                } else {
                    report.add_segment("acTL", total_chunk_bytes);
                    report.add_tag("other", "PNG Chunk", "acTL", "Malformed acTL");
                }
            }
            _ => {
                if !is_safe_preserved_png_chunk(chunk_type, payload) {
                    let name = String::from_utf8_lossy(chunk_type).to_string();
                    report.add_segment(&name, total_chunk_bytes);
                    report.add_tag(
                        "other",
                        "PNG Chunk",
                        &name,
                        &format!("{len} bytes ancillary/private data"),
                    );
                }
            }
        }

        pos = chunk_end;
    }
}

pub fn strip_png(data: &[u8]) -> Result<Vec<u8>, String> {
    strip_png_with_options(data, false)
}

pub fn strip_png_with_options(data: &[u8], strip_icc: bool) -> Result<Vec<u8>, String> {
    if data.len() < 8 || &data[0..8] != PNG_SIGNATURE {
        return Err("Invalid PNG signature".to_string());
    }

    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(PNG_SIGNATURE);

    let mut saw_ihdr = false;
    let mut saw_idat = false;
    let mut saw_iend = false;
    let mut pos = 8usize;

    while pos <= data.len().saturating_sub(12) {
        let len = u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        let chunk_type = &data[pos + 4..pos + 8];
        let Some(chunk_end) = pos.checked_add(12).and_then(|v| v.checked_add(len)) else {
            return Err("PNG chunk length overflow".to_string());
        };
        let Some(full_chunk) = data.get(pos..chunk_end) else {
            return Err("Truncated PNG chunk".to_string());
        };
        let payload = &full_chunk[8..8 + len];

        if chunk_type == b"IHDR" {
            if payload.len() != 13 {
                return Err("Invalid PNG IHDR chunk".to_string());
            }
            saw_ihdr = true;
            out.extend_from_slice(full_chunk);
        } else if chunk_type == b"IDAT" {
            saw_idat = true;
            out.extend_from_slice(full_chunk);
        } else if chunk_type == b"IEND" {
            saw_iend = true;
            out.extend_from_slice(&CANONICAL_IEND);
            break;
        } else if chunk_type == b"iCCP" {
            if !strip_icc {
                match check_png_iccp(payload) {
                    PngIccpCheck::ValidClean => {
                        out.extend_from_slice(full_chunk);
                    }
                    PngIccpCheck::ValidNeedsRename { compressed, .. } => {
                        let mut new_payload = Vec::with_capacity(5 + compressed.len());
                        new_payload.extend_from_slice(b"ICC\0\0");
                        new_payload.extend_from_slice(&compressed);
                        let crc = crc32_png(b"iCCP", &new_payload);
                        out.extend_from_slice(&(new_payload.len() as u32).to_be_bytes());
                        out.extend_from_slice(b"iCCP");
                        out.extend_from_slice(&new_payload);
                        out.extend_from_slice(&crc.to_be_bytes());
                    }
                    PngIccpCheck::Invalid(_) => {
                        // Strip invalid/spoofed iCCP chunk
                    }
                }
            }
        } else if is_safe_preserved_png_chunk(chunk_type, payload) {
            out.extend_from_slice(full_chunk);
        }

        pos = chunk_end;
    }

    if !saw_ihdr || !saw_idat || !saw_iend {
        return Err("Truncated or incomplete PNG (missing IHDR, IDAT, or IEND)".to_string());
    }

    Ok(out)
}

fn inspect_png_text(payload: &[u8], source: &str, report: &mut MetadataReport) {
    let Some(null_idx) = payload.iter().position(|&b| b == 0) else {
        report.add_tag("other", source, "Malformed tEXt", &format!("{} bytes", payload.len()));
        return;
    };
    let key = String::from_utf8_lossy(&payload[..null_idx]).to_string();
    let val_slice = &payload[null_idx + 1..];
    let val = String::from_utf8_lossy(&val_slice[..val_slice.len().min(MAX_PNG_DECOMPRESS_BYTES)])
        .to_string();
    classify_png_kv(&key, &val, source, report);
}

fn inspect_png_ztxt(payload: &[u8], report: &mut MetadataReport) {
    let Some(null_idx) = payload.iter().position(|&b| b == 0) else {
        report.add_tag(
            "other",
            "PNG zTXt",
            "Malformed zTXt",
            &format!("{} bytes", payload.len()),
        );
        return;
    };
    let key = String::from_utf8_lossy(&payload[..null_idx]).to_string();
    let rest = &payload[null_idx + 1..];
    if rest.first().copied() == Some(0) {
        if let Ok(decompressed) = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(
            &rest[1..],
            MAX_PNG_DECOMPRESS_BYTES,
        ) {
            let val = String::from_utf8_lossy(&decompressed).to_string();
            classify_png_kv(&key, &val, "PNG zTXt", report);
            return;
        }
    }
    classify_png_kv(
        &key,
        &format!("Compressed text ({} bytes)", payload.len()),
        "PNG zTXt",
        report,
    );
}

fn inspect_png_itxt(payload: &[u8], report: &mut MetadataReport) {
    let Some(null_idx) = payload.iter().position(|&b| b == 0) else {
        report.add_tag(
            "other",
            "PNG iTXt",
            "Malformed iTXt",
            &format!("{} bytes", payload.len()),
        );
        return;
    };
    let key = String::from_utf8_lossy(&payload[..null_idx]).to_string();
    let rest = &payload[null_idx + 1..];
    if rest.len() < 2 {
        classify_png_kv(&key, &format!("Truncated iTXt ({} bytes)", payload.len()), "PNG iTXt", report);
        return;
    }
    let comp_flag = rest[0];
    let comp_method = rest[1];
    let after_flags = &rest[2..];
    let Some(lang_end) = after_flags.iter().position(|&b| b == 0) else {
        classify_png_kv(&key, &format!("Malformed iTXt ({} bytes)", payload.len()), "PNG iTXt", report);
        return;
    };
    let after_lang = &after_flags[lang_end + 1..];
    let Some(trans_end) = after_lang.iter().position(|&b| b == 0) else {
        classify_png_kv(&key, &format!("Malformed iTXt ({} bytes)", payload.len()), "PNG iTXt", report);
        return;
    };
    let text_bytes = &after_lang[trans_end + 1..];
    if comp_flag == 1 {
        if comp_method == 0 {
            if let Ok(decompressed) = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(
                text_bytes,
                MAX_PNG_DECOMPRESS_BYTES,
            ) {
                let val = String::from_utf8_lossy(&decompressed).to_string();
                classify_png_kv(&key, &val, "PNG iTXt", report);
                return;
            }
        }
        classify_png_kv(
            &key,
            &format!("Compressed UTF-8 text ({} bytes)", text_bytes.len()),
            "PNG iTXt",
            report,
        );
        return;
    }
    let val = String::from_utf8_lossy(&text_bytes[..text_bytes.len().min(MAX_PNG_DECOMPRESS_BYTES)])
        .to_string();
    classify_png_kv(&key, &val, "PNG iTXt", report);
}

fn classify_png_kv(key: &str, val: &str, source: &str, report: &mut MetadataReport) {
    let key_lower = key.to_ascii_lowercase();
    if key_lower.contains("raw profile type exif") {
        if let Some(exif_bytes) = decode_imagemagick_raw_profile(val) {
            parse_exif_payload(&exif_bytes, source, report);
            return;
        }
    }
    if key_lower.contains("xmp") || val.contains("<x:xmpmeta") || val.contains("<rdf:RDF") {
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

fn decode_imagemagick_raw_profile(text: &str) -> Option<Vec<u8>> {
    // ImageMagick format: "\nexif\n   <byte_len>\n<hex...>"
    let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
    let _profile_name = lines.next()?;
    let _len_line = lines.next()?.parse::<usize>().ok()?;
    let hex_str: String = lines.collect();
    if hex_str.len() < 12 || hex_str.len() % 2 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(hex_str.len() / 2);
    for pair in hex_str.as_bytes().chunks_exact(2) {
        let hi = (pair[0] as char).to_digit(16)? as u8;
        let lo = (pair[1] as char).to_digit(16)? as u8;
        out.push((hi << 4) | lo);
    }
    Some(out)
}
