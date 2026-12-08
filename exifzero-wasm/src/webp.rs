use crate::exif_tiff::parse_exif_payload;
use crate::model::MetadataReport;
use crate::xmp_iptc::{detect_ai_markers, parse_xmp_packet};

pub fn inspect_webp(data: &[u8], report: &mut MetadataReport) {
    if data.len() < 12 || &data[0..4] != b"RIFF" || &data[8..12] != b"WEBP" {
        return;
    }

    let mut pos = 12;
    while pos + 8 <= data.len() {
        let fourcc = &data[pos..pos + 4];
        let chunk_size =
            u32::from_le_bytes([data[pos + 4], data[pos + 5], data[pos + 6], data[pos + 7]])
                as usize;
        let payload_start = pos + 8;
        let Some(payload) = data.get(payload_start..payload_start.saturating_add(chunk_size)) else {
            break;
        };
        let padded_size = chunk_size + (chunk_size & 1);
        let total_chunk_bytes = 8 + padded_size;

        match fourcc {
            b"EXIF" => {
                report.add_segment("EXIF (RIFF)", total_chunk_bytes);
                parse_exif_payload(payload, "EXIF", report);
            }
            b"XMP " => {
                report.add_segment("XMP (RIFF)", total_chunk_bytes);
                let xml = String::from_utf8_lossy(payload);
                parse_xmp_packet(&xml, "XMP", report);
            }
            b"ICCP" => {
                report.has_icc_profile = true;
            }
            b"C2PA" | b"JUMB" => {
                let name = String::from_utf8_lossy(fourcc).to_string();
                report.add_segment(&name, total_chunk_bytes);
                let txt = String::from_utf8_lossy(payload);
                detect_ai_markers(&txt, &name, report);
                report.add_ai_tag("C2PA / JUMBF");
                report.add_tag("ai", &name, "Content Credentials", &format!("{chunk_size} bytes"));
            }
            _ => {}
        }

        pos = payload_start.saturating_add(padded_size);
    }
}

pub fn strip_webp(data: &[u8]) -> Result<Vec<u8>, String> {
    if data.len() < 12 || &data[0..4] != b"RIFF" || &data[8..12] != b"WEBP" {
        return Err("Invalid WebP header".to_string());
    }

    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&[0, 0, 0, 0]);
    out.extend_from_slice(b"WEBP");

    let mut pos = 12;
    while pos + 8 <= data.len() {
        let fourcc = &data[pos..pos + 4];
        let chunk_size =
            u32::from_le_bytes([data[pos + 4], data[pos + 5], data[pos + 6], data[pos + 7]])
                as usize;
        let payload_start = pos + 8;
        let Some(payload) = data.get(payload_start..payload_start.saturating_add(chunk_size)) else {
            return Err("Truncated WebP chunk".to_string());
        };
        let padded_size = chunk_size + (chunk_size & 1);

        let should_strip = matches!(fourcc, b"EXIF" | b"XMP " | b"C2PA" | b"JUMB");

        if !should_strip {
            out.extend_from_slice(fourcc);
            out.extend_from_slice(&(chunk_size as u32).to_le_bytes());

            if fourcc == b"VP8X" && !payload.is_empty() {
                // Clear EXIF (bit 3 = 0x08) and XMP (bit 2 = 0x04) flags in VP8X header byte 0
                out.push(payload[0] & !(0x08 | 0x04));
                out.extend_from_slice(&payload[1..]);
            } else {
                out.extend_from_slice(payload);
            }

            if chunk_size & 1 == 1 {
                out.push(0);
            }
        }

        pos = payload_start.saturating_add(padded_size);
    }

    let riff_size = (out.len().saturating_sub(8)) as u32;
    out[4..8].copy_from_slice(&riff_size.to_le_bytes());

    Ok(out)
}
