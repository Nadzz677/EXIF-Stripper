use crate::exif_tiff::parse_exif_payload;
use crate::model::MetadataReport;
use crate::xmp_iptc::{detect_ai_markers, parse_iptc_app13, parse_jpeg_comment, parse_xmp_packet};

const XMP_HEADER: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";
const EXT_XMP_HEADER: &[u8] = b"http://ns.adobe.com/xmp/extension/\0";
const ICC_HEADER: &[u8] = b"ICC_PROFILE\0";

pub fn inspect_jpeg(data: &[u8], report: &mut MetadataReport) {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return;
    }

    let mut pos = 2;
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

        let Some(len_bytes) = data.get(pos..pos + 2) else {
            break;
        };
        let seg_len = u16::from_be_bytes([len_bytes[0], len_bytes[1]]) as usize;
        if seg_len < 2 {
            break;
        }
        let seg_end = pos.saturating_add(seg_len);
        let Some(payload) = data.get(pos + 2..seg_end) else {
            break;
        };

        let total_seg_bytes = 2 + seg_len;
        match marker {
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
                    report.has_icc_profile = true;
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
                let text = String::from_utf8_lossy(payload);
                detect_ai_markers(&text, "APP11", report);
                report.add_ai_tag("C2PA / JUMBF");
                report.add_tag("ai", "APP11", "JUMBF / C2PA", &format!("{total_seg_bytes} bytes"));
            }
            0xED => {
                report.add_segment("APP13 (IPTC)", total_seg_bytes);
                parse_iptc_app13(payload, report);
            }
            0xE3..=0xEA | 0xEC | 0xEF => {
                let name = format!("APP{}", marker - 0xE0);
                report.add_segment(&name, total_seg_bytes);
                report.add_tag("other", &name, "Application Segment", &format!("{total_seg_bytes} bytes"));
            }
            0xFE => {
                report.add_segment("COM (Comment)", total_seg_bytes);
                parse_jpeg_comment(payload, report);
            }
            0xDA => {
                pos = skip_entropy_scan(data, seg_end);
                continue;
            }
            _ => {}
        }

        pos = seg_end;
    }
}

pub fn strip_jpeg(data: &[u8]) -> Result<Vec<u8>, String> {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return Err("Invalid JPEG header (missing SOI marker)".to_string());
    }

    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(&[0xFF, 0xD8]);

    let mut pos = 2;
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
            break;
        }

        if marker == 0x00 {
            continue;
        }

        if marker == 0x01 || (0xD0..=0xD8).contains(&marker) {
            out.extend_from_slice(&[0xFF, marker]);
            continue;
        }

        let Some(len_bytes) = data.get(pos..pos + 2) else {
            return Err("Truncated JPEG segment length".to_string());
        };
        let seg_len = u16::from_be_bytes([len_bytes[0], len_bytes[1]]) as usize;
        if seg_len < 2 {
            return Err("Invalid JPEG segment length".to_string());
        }
        let seg_end = pos.saturating_add(seg_len);
        let Some(payload) = data.get(pos + 2..seg_end) else {
            return Err("Truncated JPEG segment payload".to_string());
        };

        let should_strip = match marker {
            // Preserve JFIF (APP0) and Adobe color transform (APP14)
            0xE0 | 0xEE => false,
            // Preserve ICC color profiles in APP2; strip other APP2 blocks (e.g. MPF)
            0xE2 => !payload.starts_with(ICC_HEADER),
            // Strip APP1 (EXIF/XMP), APP3..APP13 (IPTC/C2PA/etc), APP15, and COM
            0xE1 | 0xE3..=0xED | 0xEF | 0xFE => true,
            _ => false,
        };

        if !should_strip {
            out.extend_from_slice(&[0xFF, marker]);
            out.extend_from_slice(len_bytes);
            out.extend_from_slice(payload);
        }

        if marker == 0xDA {
            let scan_end = skip_entropy_scan(data, seg_end);
            out.extend_from_slice(&data[seg_end..scan_end]);
            pos = scan_end;
        } else {
            pos = seg_end;
        }
    }

    if !out.ends_with(&[0xFF, 0xD9]) {
        out.extend_from_slice(&[0xFF, 0xD9]);
    }

    Ok(out)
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
            // 0x00 is byte stuffing; 0xD0..=0xD7 are RSTn restart markers inside entropy stream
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
