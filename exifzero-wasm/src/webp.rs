use crate::exif_tiff::parse_exif_payload;
use crate::icc::validate_raw_icc;
use crate::model::MetadataReport;
use crate::xmp_iptc::{detect_ai_markers, parse_xmp_packet};

pub fn inspect_webp(data: &[u8], report: &mut MetadataReport) {
    if data.len() < 12 || &data[0..4] != b"RIFF" || &data[8..12] != b"WEBP" {
        return;
    }

    let declared_riff_size =
        u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let raw_riff_end = 8usize.saturating_add(declared_riff_size);
    let declared_end = raw_riff_end.min(data.len());

    let mut pos = 12usize;
    while pos <= declared_end.saturating_sub(8) {
        let fourcc = &data[pos..pos + 4];
        let chunk_size =
            u32::from_le_bytes([data[pos + 4], data[pos + 5], data[pos + 6], data[pos + 7]])
                as usize;
        let payload_start = pos + 8;
        let Some(payload_end) = payload_start.checked_add(chunk_size) else {
            break;
        };
        let Some(payload) = data.get(payload_start..payload_end) else {
            break;
        };
        if payload_end > declared_end {
            break;
        }
        let Some(padded_size) = chunk_size.checked_add(chunk_size & 1) else {
            break;
        };
        let total_chunk_bytes = 8usize.saturating_add(padded_size);

        match fourcc {
            b"VP8 " => {
                if payload.len() >= 10 && payload[3..6] == [0x9D, 0x01, 0x2A] {
                    let w = (u16::from_le_bytes([payload[6], payload[7]]) & 0x3FFF) as u32;
                    let h = (u16::from_le_bytes([payload[8], payload[9]]) & 0x3FFF) as u32;
                    if report.technical.width.is_none() {
                        report.technical.width = Some(w);
                        report.technical.height = Some(h);
                    }
                    report.technical.bit_depth.get_or_insert(8);
                    report.technical.color_type.get_or_insert_with(|| "YCbCr".to_string());
                    report.technical.encoding.get_or_insert_with(|| "Lossy (VP8)".to_string());
                    report.technical.has_alpha.get_or_insert(false);
                }
            }
            b"VP8L" => {
                if payload.len() >= 5 && payload[0] == 0x2F {
                    let bits = u32::from_le_bytes([payload[1], payload[2], payload[3], payload[4]]);
                    let w = (bits & 0x3FFF) + 1;
                    let h = ((bits >> 14) & 0x3FFF) + 1;
                    let alpha = ((bits >> 28) & 1) == 1;
                    if report.technical.width.is_none() {
                        report.technical.width = Some(w);
                        report.technical.height = Some(h);
                    }
                    report.technical.bit_depth.get_or_insert(8);
                    report.technical.has_alpha.get_or_insert(alpha);
                    report
                        .technical
                        .color_type
                        .get_or_insert_with(|| if alpha { "RGBA" } else { "RGB" }.to_string());
                    report
                        .technical
                        .encoding
                        .get_or_insert_with(|| "Lossless (VP8L)".to_string());
                }
            }
            b"ALPH" => {
                report.technical.has_alpha = Some(true);
            }
            b"ANIM" => {
                if payload.len() != 6 {
                    report.add_segment("ANIM (Malformed)", total_chunk_bytes);
                    report.add_tag(
                        "other",
                        "WebP ANIM",
                        "Malformed ANIM Chunk",
                        &format!("{chunk_size} bytes"),
                    );
                } else {
                    report.technical.is_animated = Some(true);
                    report.technical.encoding = Some("Animated WebP".to_string());
                }
            }
            b"VP8X" => {
                if payload.len() >= 10 {
                    let w = 1 + u32::from_le_bytes([payload[4], payload[5], payload[6], 0]);
                    let h = 1 + u32::from_le_bytes([payload[7], payload[8], payload[9], 0]);
                    report.technical.width = Some(w);
                    report.technical.height = Some(h);
                    report.technical.has_alpha = Some((payload[0] & 0x10) != 0);
                    let anim = (payload[0] & 0x02) != 0;
                    report.technical.is_animated = Some(anim);
                    if anim {
                        report.technical.encoding = Some("Animated WebP".to_string());
                    }
                }
                if payload.len() < 10
                    || payload.len() > 10
                    || (payload[0] & 0xC1) != 0
                    || payload[1..4] != [0, 0, 0]
                {
                    report.add_segment("VP8X (Extra/Reserved Bytes)", total_chunk_bytes);
                    report.add_tag(
                        "other",
                        "WebP VP8X",
                        "Non-standard VP8X Header",
                        &format!("{chunk_size} bytes"),
                    );
                }
            }
            b"ANMF" => {
                if payload.len() >= 24 {
                    if payload[15] & !0x03 != 0 {
                        report.add_segment("ANMF (Reserved Bits)", 1);
                        report.add_tag("other", "WebP ANMF", "ANMF Reserved Flags", "Non-zero bits");
                    }
                    inspect_anmf_subchunks(&payload[16..], report);
                }
            }
            b"ICCP" => match validate_raw_icc(payload) {
                Ok(declared_icc_size) => {
                    report.has_icc_profile = true;
                    if payload.len() > declared_icc_size {
                        let extra = payload.len() - declared_icc_size;
                        report.add_segment("ICCP (Trailing Data)", extra);
                        report.add_tag(
                            "other",
                            "WebP ICCP",
                            "ICC Trailing Covert Data",
                            &format!("{extra} bytes"),
                        );
                    }
                }
                Err(reason) => {
                    report.add_segment("ICCP (Invalid/Spoofed)", total_chunk_bytes);
                    report.add_tag("other", "WebP ICCP", "Invalid / Spoofed ICC", reason);
                }
            },
            b"EXIF" => {
                report.add_segment("EXIF (RIFF)", total_chunk_bytes);
                parse_exif_payload(payload, "EXIF", report);
            }
            b"XMP " | b"XMP\0" => {
                report.add_segment("XMP (RIFF)", total_chunk_bytes);
                let xml = String::from_utf8_lossy(&payload[..payload.len().min(256 * 1024)]);
                parse_xmp_packet(&xml, "XMP", report);
            }
            b"C2PA" | b"JUMB" => {
                let name = String::from_utf8_lossy(fourcc).to_string();
                report.add_segment(&name, total_chunk_bytes);
                let txt = String::from_utf8_lossy(&payload[..payload.len().min(65_536)]);
                detect_ai_markers(&txt, &name, report);
                report.add_ai_tag("C2PA / JUMBF");
                report.add_tag(
                    "ai",
                    &name,
                    "Content Credentials",
                    &format!("{chunk_size} bytes"),
                );
            }
            _ => {
                let name = String::from_utf8_lossy(fourcc).to_string();
                report.add_segment(&format!("RIFF {name}"), total_chunk_bytes);
                let preview_slice = &payload[..payload.len().min(65_536)];
                let preview = String::from_utf8_lossy(preview_slice);
                detect_ai_markers(&preview, &name, report);
                report.add_tag(
                    "other",
                    "WebP Chunk",
                    &name,
                    &format!("{chunk_size} bytes ancillary/metadata"),
                );
            }
        }

        let Some(next_pos) = payload_start.checked_add(padded_size) else {
            break;
        };
        pos = next_pos;
    }

    if raw_riff_end < data.len() {
        let trailing = &data[raw_riff_end..];
        report.add_segment("Trailing Data (Post-RIFF)", trailing.len());
        report.add_tag(
            "other",
            "Post-RIFF",
            "Trailing Data",
            &format!("{} bytes appended after RIFF", trailing.len()),
        );
        crate::scan_embedded_containers(trailing, "Post-RIFF", report);
    }
}

fn inspect_anmf_subchunks(subdata: &[u8], report: &mut MetadataReport) {
    let mut pos = 0usize;
    while pos <= subdata.len().saturating_sub(8) {
        let fourcc = &subdata[pos..pos + 4];
        let size = u32::from_le_bytes([
            subdata[pos + 4],
            subdata[pos + 5],
            subdata[pos + 6],
            subdata[pos + 7],
        ]) as usize;
        let payload_start = pos + 8;
        let Some(payload_end) = payload_start.checked_add(size) else {
            break;
        };
        if payload_end > subdata.len() {
            break;
        }
        let Some(padded) = size.checked_add(size & 1) else {
            break;
        };
        if !matches!(fourcc, b"ALPH" | b"VP8 " | b"VP8L") {
            let name = String::from_utf8_lossy(fourcc).to_string();
            report.add_segment(&format!("ANMF {name}"), 8usize.saturating_add(padded));
            report.add_tag(
                "other",
                "WebP ANMF",
                &format!("ANMF Subchunk {name}"),
                &format!("{size} bytes"),
            );
        }
        pos = match payload_start.checked_add(padded) {
            Some(next) => next,
            None => break,
        };
    }
}

pub fn strip_webp(data: &[u8]) -> Result<Vec<u8>, String> {
    strip_webp_with_options(data, false)
}

pub fn strip_webp_with_options(data: &[u8], strip_icc: bool) -> Result<Vec<u8>, String> {
    if data.len() < 12 || &data[0..4] != b"RIFF" || &data[8..12] != b"WEBP" {
        return Err("Invalid WebP header".to_string());
    }

    let declared_riff_size =
        u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let raw_riff_end = 8usize
        .checked_add(declared_riff_size)
        .ok_or_else(|| "WebP RIFF size overflow".to_string())?;
    if raw_riff_end > data.len() {
        return Err("Truncated WebP RIFF container".to_string());
    }

    let mut out = Vec::with_capacity(raw_riff_end);
    out.extend_from_slice(b"RIFF\0\0\0\0WEBP");

    let mut vp8x_out_offset: Option<usize> = None;
    let mut kept_iccp = false;
    let mut kept_alph = false;
    let mut kept_anim = false;
    let mut saw_image_chunk = false;

    let mut pos = 12usize;
    while pos <= raw_riff_end.saturating_sub(8) {
        let fourcc = &data[pos..pos + 4];
        let chunk_size =
            u32::from_le_bytes([data[pos + 4], data[pos + 5], data[pos + 6], data[pos + 7]])
                as usize;
        let payload_start = pos + 8;
        let payload_end = payload_start
            .checked_add(chunk_size)
            .ok_or_else(|| "WebP chunk size overflow".to_string())?;
        if payload_end > raw_riff_end {
            return Err("Truncated WebP chunk".to_string());
        }
        let payload = &data[payload_start..payload_end];
        let padded_size = chunk_size
            .checked_add(chunk_size & 1)
            .ok_or_else(|| "WebP chunk padding overflow".to_string())?;
        let next_pos = payload_start
            .checked_add(padded_size)
            .ok_or_else(|| "WebP chunk offset overflow".to_string())?;
        if next_pos > raw_riff_end {
            return Err("Truncated WebP chunk padding".to_string());
        }

        match fourcc {
            b"VP8 " | b"VP8L" => {
                saw_image_chunk = true;
                write_riff_chunk(&mut out, fourcc, payload);
            }
            b"ALPH" => {
                kept_alph = true;
                write_riff_chunk(&mut out, fourcc, payload);
            }
            b"ANIM" => {
                if payload.len() == 6 {
                    kept_anim = true;
                    write_riff_chunk(&mut out, fourcc, payload);
                }
            }
            b"VP8X" => {
                if payload.len() < 10 {
                    return Err("Invalid WebP VP8X header".to_string());
                }
                if vp8x_out_offset.is_none() {
                    vp8x_out_offset = Some(out.len());
                    let mut clean_vp8x = [0u8; 10];
                    // Clear EXIF (0x08), XMP (0x04), and reserved bits (0xC1)
                    clean_vp8x[0] = payload[0] & 0x32;
                    clean_vp8x[4..10].copy_from_slice(&payload[4..10]);
                    write_riff_chunk(&mut out, b"VP8X", &clean_vp8x);
                }
            }
            b"ANMF" => {
                if payload.len() >= 24 {
                    if let Some(clean_anmf) = rebuild_clean_anmf(payload) {
                        saw_image_chunk = true;
                        write_riff_chunk(&mut out, b"ANMF", &clean_anmf);
                    }
                }
            }
            b"ICCP" => {
                if !strip_icc {
                    if let Ok(declared_icc_size) = validate_raw_icc(payload) {
                        kept_iccp = true;
                        write_riff_chunk(&mut out, b"ICCP", &payload[..declared_icc_size]);
                    }
                }
            }
            _ => {
                // Allowlist: strip EXIF, XMP , XMP\0, LIST, C2PA, JUMB, and all unknown chunks
            }
        }

        pos = next_pos;
    }

    if !saw_image_chunk || pos != raw_riff_end {
        return Err("Incomplete or truncated WebP image stream".to_string());
    }

    if let Some(vp8x_off) = vp8x_out_offset {
        let mut flags = 0u8;
        if kept_iccp {
            flags |= 0x20;
        }
        if kept_alph {
            flags |= 0x10;
        }
        if kept_anim {
            flags |= 0x02;
        }
        // Preserve original ALPH bit if ANMF frames carried alpha
        if (out[vp8x_off + 8] & 0x10) != 0 {
            flags |= 0x10;
        }
        out[vp8x_off + 8] = flags;
    }

    let riff_size = (out.len().saturating_sub(8)) as u32;
    out[4..8].copy_from_slice(&riff_size.to_le_bytes());

    Ok(out)
}

fn write_riff_chunk(out: &mut Vec<u8>, fourcc: &[u8], payload: &[u8]) {
    out.extend_from_slice(fourcc);
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(payload);
    if payload.len() & 1 == 1 {
        out.push(0);
    }
}

fn rebuild_clean_anmf(payload: &[u8]) -> Option<Vec<u8>> {
    let mut rebuilt = Vec::with_capacity(payload.len());
    rebuilt.extend_from_slice(&payload[..16]);
    rebuilt[15] &= 0x03;

    let subdata = &payload[16..];
    let mut pos = 0usize;
    let mut has_frame_pixels = false;

    while pos <= subdata.len().saturating_sub(8) {
        let fourcc = &subdata[pos..pos + 4];
        let size = u32::from_le_bytes([
            subdata[pos + 4],
            subdata[pos + 5],
            subdata[pos + 6],
            subdata[pos + 7],
        ]) as usize;
        let payload_start = pos + 8;
        let payload_end = payload_start.checked_add(size)?;
        if payload_end > subdata.len() {
            return None;
        }
        let padded = size.checked_add(size & 1)?;
        let next_pos = payload_start.checked_add(padded)?;
        if next_pos > subdata.len() {
            return None;
        }

        if matches!(fourcc, b"ALPH" | b"VP8 " | b"VP8L") {
            if matches!(fourcc, b"VP8 " | b"VP8L") {
                has_frame_pixels = true;
            }
            write_riff_chunk(&mut rebuilt, fourcc, &subdata[payload_start..payload_end]);
        }

        pos = next_pos;
    }

    if has_frame_pixels && pos == subdata.len() {
        Some(rebuilt)
    } else {
        None
    }
}
