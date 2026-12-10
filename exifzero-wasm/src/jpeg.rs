use crate::exif_tiff::parse_exif_payload;
use crate::icc::validate_raw_icc;
use crate::model::MetadataReport;
use crate::xmp_iptc::{detect_ai_markers, parse_iptc_app13, parse_jpeg_comment, parse_xmp_packet};

const XMP_HEADER: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";
const EXT_XMP_HEADER: &[u8] = b"http://ns.adobe.com/xmp/extension/\0";
const ICC_HEADER: &[u8] = b"ICC_PROFILE\0";
const MAX_ICC_CHUNKS: usize = 255;
const MAX_ICC_BYTES: usize = 4 * 1024 * 1024;

pub fn inspect_jpeg(data: &[u8], report: &mut MetadataReport) {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return;
    }

    let icc_valid = validate_jpeg_icc_segments(data);
    let mut pos = 2usize;

    while pos < data.len() {
        let junk_start = pos;
        while pos < data.len() && data[pos] != 0xFF {
            pos += 1;
        }
        if pos > junk_start {
            let junk_len = pos - junk_start;
            report.add_segment("Inter-segment Data", junk_len);
            report.add_tag(
                "other",
                "JPEG",
                "Non-standard Inter-segment Data",
                &format!("{junk_len} bytes"),
            );
        }

        while pos < data.len() && data[pos] == 0xFF {
            pos += 1;
        }
        if pos >= data.len() {
            break;
        }

        let marker = data[pos];
        pos += 1;

        if marker == 0xD9 {
            break;
        }
        if marker == 0xD8 {
            report.add_segment("JPEG (Duplicate SOI)", 2);
            report.add_tag("other", "JPEG", "Embedded Duplicate SOI", "2 bytes");
            continue;
        }
        if marker == 0x00 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }

        let Some(len_bytes) = data.get(pos..pos.saturating_add(2)) else {
            break;
        };
        let seg_len = u16::from_be_bytes([len_bytes[0], len_bytes[1]]) as usize;
        if seg_len < 2 {
            break;
        }
        let Some(seg_end) = pos.checked_add(seg_len) else {
            break;
        };
        let Some(payload) = data.get(pos + 2..seg_end) else {
            break;
        };

        let total_seg_bytes = 2 + seg_len;
        match marker {
            0xE0 => {
                if payload.starts_with(b"JFIF\0") && payload.len() >= 14 {
                    let units = payload[7];
                    let xd = u16::from_be_bytes([payload[8], payload[9]]);
                    let yd = u16::from_be_bytes([payload[10], payload[11]]);
                    if units == 1 && xd > 0 && yd > 0 {
                        report.technical.dpi = Some(format!("{xd} × {yd} DPI"));
                    } else if units == 2 && xd > 0 && yd > 0 {
                        let dx = ((xd as f64) * 2.54).round() as u32;
                        let dy = ((yd as f64) * 2.54).round() as u32;
                        report.technical.dpi = Some(format!("{dx} × {dy} DPI"));
                    }
                    if payload.len() > 14 || payload[12] != 0 || payload[13] != 0 {
                        let extra = payload.len().saturating_sub(14);
                        report.add_segment("APP0 (JFIF Thumbnail)", extra.max(2));
                        report.add_tag(
                            "other",
                            "APP0",
                            "JFIF Embedded Thumbnail",
                            &format!("{}x{} RGB ({extra} bytes)", payload[12], payload[13]),
                        );
                    }
                } else if payload.starts_with(b"JFXX\0") {
                    report.add_segment("APP0 (JFXX)", total_seg_bytes);
                    report.add_tag(
                        "other",
                        "APP0",
                        "JFXX Thumbnail Extension",
                        &format!("{total_seg_bytes} bytes"),
                    );
                } else {
                    report.add_segment("APP0 (Custom)", total_seg_bytes);
                    report.add_tag(
                        "other",
                        "APP0",
                        "Custom APP0",
                        &format!("{total_seg_bytes} bytes"),
                    );
                }
            }
            0xE1 => {
                if payload.starts_with(b"Exif\0\0") {
                    report.add_segment("APP1 (EXIF)", total_seg_bytes);
                    parse_exif_payload(payload, "EXIF", report);
                } else if payload.starts_with(XMP_HEADER) {
                    report.add_segment("APP1 (XMP)", total_seg_bytes);
                    let xml = String::from_utf8_lossy(&payload[XMP_HEADER.len()..]);
                    parse_xmp_packet(&xml, "XMP", report);
                } else if payload.starts_with(EXT_XMP_HEADER) {
                    report.add_segment("APP1 (ExtXMP)", total_seg_bytes);
                    let rest = payload.get(EXT_XMP_HEADER.len() + 40..).unwrap_or(&[]);
                    let xml = String::from_utf8_lossy(rest);
                    parse_xmp_packet(&xml, "Extended XMP", report);
                } else {
                    report.add_segment("APP1", total_seg_bytes);
                    report.add_tag(
                        "other",
                        "APP1",
                        "Custom APP1",
                        &format!("{total_seg_bytes} bytes"),
                    );
                }
            }
            0xE2 => {
                if payload.starts_with(ICC_HEADER) {
                    if icc_valid {
                        report.has_icc_profile = true;
                    } else {
                        report.add_segment("APP2 (Invalid/Spoofed ICC)", total_seg_bytes);
                        report.add_tag(
                            "other",
                            "APP2",
                            "Spoofed / Malformed ICC",
                            &format!("{total_seg_bytes} bytes"),
                        );
                    }
                } else if payload.starts_with(b"MPF\0") {
                    report.add_segment("APP2 (MPF Multi-Picture)", total_seg_bytes);
                    report.add_tag(
                        "other",
                        "APP2",
                        "MPF Multi-Picture Index",
                        &format!("{total_seg_bytes} bytes"),
                    );
                } else {
                    report.add_segment("APP2", total_seg_bytes);
                    report.add_tag(
                        "other",
                        "APP2",
                        "Extended APP2",
                        &format!("{total_seg_bytes} bytes"),
                    );
                }
            }
            0xEB => {
                report.add_segment("APP11 (JUMBF/C2PA)", total_seg_bytes);
                let slice = &payload[..payload.len().min(65_536)];
                let text = String::from_utf8_lossy(slice);
                detect_ai_markers(&text, "APP11", report);
                report.add_ai_tag("C2PA / JUMBF");
                report.add_tag("ai", "APP11", "JUMBF / C2PA", &format!("{total_seg_bytes} bytes"));
            }
            0xED => {
                report.add_segment("APP13 (IPTC)", total_seg_bytes);
                parse_iptc_app13(payload, report);
            }
            0xEE => {
                if payload.starts_with(b"Adobe") && payload.len() >= 12 {
                    if payload.len() > 12 {
                        let extra = payload.len() - 12;
                        report.add_segment("APP14 (Extra)", extra);
                        report.add_tag(
                            "other",
                            "APP14",
                            "Adobe APP14 Trailing Data",
                            &format!("{extra} bytes"),
                        );
                    }
                } else {
                    report.add_segment("APP14 (Custom)", total_seg_bytes);
                    report.add_tag(
                        "other",
                        "APP14",
                        "Custom APP14",
                        &format!("{total_seg_bytes} bytes"),
                    );
                }
            }
            0xE3..=0xEA | 0xEC | 0xEF => {
                let name = format!("APP{}", marker - 0xE0);
                report.add_segment(&name, total_seg_bytes);
                report.add_tag(
                    "other",
                    &name,
                    "Application Segment",
                    &format!("{total_seg_bytes} bytes"),
                );
            }
            0xFE => {
                report.add_segment("COM (Comment)", total_seg_bytes);
                parse_jpeg_comment(payload, report);
            }
            0xC0..=0xC3 => {
                if payload.len() >= 6 && report.technical.width.is_none() {
                    let precision = payload[0];
                    let h = u16::from_be_bytes([payload[1], payload[2]]) as u32;
                    let w = u16::from_be_bytes([payload[3], payload[4]]) as u32;
                    let comps = payload[5];
                    report.technical.width = Some(w);
                    report.technical.height = Some(h);
                    report.technical.bit_depth = Some(precision);
                    report.technical.has_alpha = Some(false);
                    report.technical.color_type = Some(match comps {
                        1 => "Grayscale".to_string(),
                        3 => "YCbCr".to_string(),
                        4 => "CMYK".to_string(),
                        _ => format!("{comps} channels"),
                    });
                    report.technical.encoding = Some(match marker {
                        0xC0 => "Baseline DCT".to_string(),
                        0xC1 => "Extended Sequential".to_string(),
                        0xC2 => "Progressive DCT".to_string(),
                        _ => "Lossless JPEG".to_string(),
                    });
                }
            }
            0xDA => {
                pos = skip_entropy_scan(data, seg_end);
                continue;
            }
            _ => {}
        }

        pos = seg_end;
    }

    // Detect post-EOI trailing bytes (e.g. Google/Samsung Motion Photo MP4 or secondary MPF JPEG)
    if pos < data.len() {
        let trailing = &data[pos..];
        report.add_segment("Trailing Data (Post-EOI)", trailing.len());
        let desc = if trailing.windows(4).take(64).any(|w| w == b"ftyp") {
            format!("Embedded Motion Photo Video / Container ({} bytes)", trailing.len())
        } else if trailing.starts_with(&[0xFF, 0xD8]) {
            format!("Appended Secondary JPEG / MPF Stream ({} bytes)", trailing.len())
        } else {
            format!("{} bytes appended after EOI", trailing.len())
        };
        report.add_tag("other", "Post-EOI", "Trailing Data", &desc);
        crate::scan_embedded_containers(trailing, "Post-EOI", report);
    }
}

pub fn strip_jpeg(data: &[u8]) -> Result<Vec<u8>, String> {
    strip_jpeg_with_options(data, false)
}

pub fn strip_jpeg_with_options(data: &[u8], strip_icc: bool) -> Result<Vec<u8>, String> {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return Err("Invalid JPEG header (missing SOI marker)".to_string());
    }

    let icc_valid = !strip_icc && validate_jpeg_icc_segments(data);
    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(&[0xFF, 0xD8]);

    let mut saw_sos = false;
    let mut saw_eoi = false;
    let mut pos = 2usize;

    while pos < data.len() {
        while pos < data.len() && data[pos] != 0xFF {
            pos += 1;
        }
        while pos < data.len() && data[pos] == 0xFF {
            pos += 1;
        }
        if pos >= data.len() {
            break;
        }

        let marker = data[pos];
        pos += 1;

        if marker == 0xD9 {
            out.extend_from_slice(&[0xFF, 0xD9]);
            saw_eoi = true;
            break;
        }

        if marker == 0x00 || marker == 0xD8 {
            continue;
        }

        if marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            out.extend_from_slice(&[0xFF, marker]);
            continue;
        }

        let Some(len_bytes) = data.get(pos..pos.saturating_add(2)) else {
            return Err("Truncated JPEG segment length".to_string());
        };
        let seg_len = u16::from_be_bytes([len_bytes[0], len_bytes[1]]) as usize;
        if seg_len < 2 {
            return Err("Invalid JPEG segment length".to_string());
        }
        let Some(seg_end) = pos.checked_add(seg_len) else {
            return Err("JPEG segment offset overflow".to_string());
        };
        let Some(payload) = data.get(pos + 2..seg_end) else {
            return Err("Truncated JPEG segment payload".to_string());
        };

        match marker {
            0xE0 => {
                // Sanitize JFIF header to 14 bytes with zeroed thumbnail dimensions; strip JFXX/custom APP0
                if payload.starts_with(b"JFIF\0") && payload.len() >= 14 {
                    out.extend_from_slice(&[0xFF, 0xE0]);
                    out.extend_from_slice(&16u16.to_be_bytes());
                    out.extend_from_slice(&payload[..12]);
                    out.extend_from_slice(&[0x00, 0x00]);
                }
            }
            0xEE => {
                // Sanitize Adobe APP14 to strictly 12 bytes; strip non-Adobe APP14
                if payload.starts_with(b"Adobe") && payload.len() >= 12 {
                    out.extend_from_slice(&[0xFF, 0xEE]);
                    out.extend_from_slice(&14u16.to_be_bytes());
                    out.extend_from_slice(&payload[..12]);
                }
            }
            0xE2 => {
                if icc_valid && payload.starts_with(ICC_HEADER) {
                    out.extend_from_slice(&[0xFF, 0xE2]);
                    out.extend_from_slice(len_bytes);
                    out.extend_from_slice(payload);
                }
            }
            0xE1 | 0xE3..=0xED | 0xEF | 0xFE => {
                // Strip APP1 (EXIF/XMP), APP3..APP13 (IPTC/C2PA), APP15, COM
            }
            _ => {
                out.extend_from_slice(&[0xFF, marker]);
                out.extend_from_slice(len_bytes);
                out.extend_from_slice(payload);
            }
        }

        if marker == 0xDA {
            saw_sos = true;
            let scan_end = skip_entropy_scan(data, seg_end);
            out.extend_from_slice(&data[seg_end..scan_end]);
            pos = scan_end;
        } else {
            pos = seg_end;
        }
    }

    if !saw_sos || !saw_eoi {
        return Err("Truncated or incomplete JPEG stream (missing SOS or EOI)".to_string());
    }

    Ok(out)
}

fn validate_jpeg_icc_segments(data: &[u8]) -> bool {
    let mut chunks: Vec<(u8, u8, &[u8])> = Vec::new();
    let mut pos = 2usize;

    while pos < data.len() {
        while pos < data.len() && data[pos] != 0xFF {
            pos += 1;
        }
        while pos < data.len() && data[pos] == 0xFF {
            pos += 1;
        }
        if pos >= data.len() {
            break;
        }
        let marker = data[pos];
        pos += 1;
        if marker == 0xD9 {
            break;
        }
        if marker == 0x00 || marker == 0x01 || (0xD0..=0xD8).contains(&marker) {
            continue;
        }
        let Some(len_bytes) = data.get(pos..pos.saturating_add(2)) else {
            break;
        };
        let seg_len = u16::from_be_bytes([len_bytes[0], len_bytes[1]]) as usize;
        if seg_len < 2 {
            break;
        }
        let Some(seg_end) = pos.checked_add(seg_len) else {
            break;
        };
        let Some(payload) = data.get(pos + 2..seg_end) else {
            break;
        };

        if marker == 0xE2 && payload.starts_with(ICC_HEADER) {
            if payload.len() <= 14 {
                return false;
            }
            let seq_no = payload[12];
            let num_markers = payload[13];
            if seq_no == 0 || num_markers == 0 || seq_no > num_markers {
                return false;
            }
            if chunks.len() >= MAX_ICC_CHUNKS {
                return false;
            }
            chunks.push((seq_no, num_markers, &payload[14..]));
        }

        if marker == 0xDA {
            pos = skip_entropy_scan(data, seg_end);
        } else {
            pos = seg_end;
        }
    }

    if chunks.is_empty() {
        return false;
    }

    let expected_total = chunks[0].1;
    if chunks.len() != expected_total as usize || chunks.iter().any(|c| c.1 != expected_total) {
        return false;
    }

    chunks.sort_by_key(|c| c.0);
    let mut reassembled = Vec::new();
    for (idx, (seq_no, _, slice)) in chunks.iter().enumerate() {
        if *seq_no as usize != idx + 1 {
            return false;
        }
        if reassembled.len().saturating_add(slice.len()) > MAX_ICC_BYTES {
            return false;
        }
        reassembled.extend_from_slice(slice);
    }

    matches!(validate_raw_icc(&reassembled), Ok(sz) if sz == reassembled.len())
}

fn skip_entropy_scan(data: &[u8], start: usize) -> usize {
    let mut i = start;
    while i < data.len() {
        if data[i] == 0xFF {
            let mut j = i + 1;
            while j < data.len() && data[j] == 0xFF {
                j += 1;
            }
            if j >= data.len() {
                return data.len();
            }
            let next = data[j];
            if next != 0x00 && !(0xD0..=0xD7).contains(&next) {
                return i;
            }
            i = j + 1;
        } else {
            i += 1;
        }
    }
    data.len()
}
