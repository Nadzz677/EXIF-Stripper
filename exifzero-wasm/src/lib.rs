pub mod exif_tiff;
pub mod icc;
pub mod jpeg;
pub mod model;
pub mod png;
pub mod webp;
pub mod xmp_iptc;

use wasm_bindgen::prelude::*;

use crate::exif_tiff::parse_exif_payload;
use crate::jpeg::{inspect_jpeg, strip_jpeg_with_options};
use crate::model::MetadataReport;
use crate::png::{inspect_png, strip_png_with_options, PNG_SIGNATURE};
use crate::webp::{inspect_webp, strip_webp_with_options};
use crate::xmp_iptc::parse_xmp_packet;

const MAX_CONTAINER_SCAN_MATCHES: usize = 16;
const MAX_EMBEDDED_PACKET_BYTES: usize = 256 * 1024;
const C2PA_UUID: &[u8; 16] = b"\xD8\xFE\xC3\xD6\x1B\x0E\x48\x3C\x92\x97\x58\x28\x87\x7E\xC4\x81";

fn is_heif_brand(brand: &[u8]) -> bool {
    matches!(
        brand,
        b"heic"
            | b"heix"
            | b"hevc"
            | b"hevx"
            | b"heis"
            | b"heim"
            | b"hevm"
            | b"hevs"
            | b"mif1"
            | b"msf1"
            | b"miaf"
            | b"MiHE"
            | b"MiHB"
    )
}

fn is_avif_brand(brand: &[u8]) -> bool {
    matches!(brand, b"avif" | b"avis")
}

pub fn detect_format(data: &[u8]) -> &'static str {
    if data.len() >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF {
        "jpeg"
    } else if data.len() >= 8 && &data[0..8] == PNG_SIGNATURE {
        "png"
    } else if data.len() >= 12 && &data[0..4] == b"RIFF" && &data[8..12] == b"WEBP" {
        "webp"
    } else if data.len() >= 12 && &data[4..8] == b"ftyp" {
        let major = &data[8..12];
        if is_avif_brand(major) {
            return "avif";
        }
        if is_heif_brand(major) {
            return "heic";
        }
        let box_len = (u32::from_be_bytes([data[0], data[1], data[2], data[3]]) as usize)
            .clamp(12, data.len().min(256));
        if let Some(compat) = data.get(16..box_len) {
            if compat.chunks_exact(4).any(is_avif_brand) {
                return "avif";
            }
            if compat.chunks_exact(4).any(is_heif_brand) {
                return "heic";
            }
        }
        "unknown"
    } else {
        "unknown"
    }
}

pub fn inspect_image_internal(data: &[u8]) -> MetadataReport {
    let format = detect_format(data);
    let mut report = MetadataReport::new(format, data.len());

    match format {
        "jpeg" => inspect_jpeg(data, &mut report),
        "png" => inspect_png(data, &mut report),
        "webp" => inspect_webp(data, &mut report),
        "heic" => inspect_isobmff(data, "HEIC", &mut report),
        "avif" => inspect_isobmff(data, "AVIF", &mut report),
        _ => {}
    }

    report.finalize();
    report
}

pub fn strip_lossless_internal(data: &[u8]) -> Result<Vec<u8>, String> {
    strip_lossless_with_options_internal(data, false)
}

pub fn strip_lossless_with_options_internal(
    data: &[u8],
    strip_icc: bool,
) -> Result<Vec<u8>, String> {
    match detect_format(data) {
        "jpeg" => strip_jpeg_with_options(data, strip_icc),
        "png" => strip_png_with_options(data, strip_icc),
        "webp" => strip_webp_with_options(data, strip_icc),
        "heic" => Err("HEIC requires client-side decoding before lossless stripping".to_string()),
        "avif" => Err("AVIF requires client-side decoding before stripping".to_string()),
        _ => Err("Unsupported image format".to_string()),
    }
}

fn inspect_isobmff(data: &[u8], label_prefix: &str, report: &mut MetadataReport) {
    extract_isobmff_ispe_dimensions(data, report);
    scan_embedded_containers(data, label_prefix, report);
}

fn extract_isobmff_ispe_dimensions(data: &[u8], report: &mut MetadataReport) {
    // ISO-BMFF ispe full-box: [size: u32_be == 20, b"ispe", version/flags: u32, width: u32_be, height: u32_be]
    let mut best: Option<(u32, u32)> = None;
    let mut offset = 4usize;
    while offset + 16 <= data.len() {
        let Some(rel) = find_subslice(&data[offset..], b"ispe") else {
            break;
        };
        let type_pos = offset + rel;
        if type_pos >= 4 && type_pos + 16 <= data.len() {
            let box_size = u32::from_be_bytes([
                data[type_pos - 4],
                data[type_pos - 3],
                data[type_pos - 2],
                data[type_pos - 1],
            ]);
            let version = data[type_pos + 4];
            let w = u32::from_be_bytes([
                data[type_pos + 8],
                data[type_pos + 9],
                data[type_pos + 10],
                data[type_pos + 11],
            ]);
            let h = u32::from_be_bytes([
                data[type_pos + 12],
                data[type_pos + 13],
                data[type_pos + 14],
                data[type_pos + 15],
            ]);
            if box_size == 20 && version == 0 && (1..=65_535).contains(&w) && (1..=65_535).contains(&h)
            {
                let area = (w as u64) * (h as u64);
                let prev_area = best.map_or(0, |(pw, ph)| (pw as u64) * (ph as u64));
                if area >= prev_area {
                    best = Some((w, h));
                }
            }
        }
        offset = type_pos.saturating_add(4);
    }

    if let Some((w, h)) = best {
        report.technical.width = Some(w);
        report.technical.height = Some(h);
    }
}

pub(crate) fn scan_embedded_containers(
    data: &[u8],
    label_prefix: &str,
    report: &mut MetadataReport,
) {
    // 1. Scan all Exif\0\0 blocks
    let mut offset = 0usize;
    let mut matches = 0usize;
    while matches < MAX_CONTAINER_SCAN_MATCHES {
        let Some(rel) = find_subslice(&data[offset..], b"Exif\0\0") else {
            break;
        };
        let pos = offset + rel;
        let candidate = &data[pos..];
        if candidate.len() >= 14
            && (&candidate[6..10] == b"II\x2A\x00" || &candidate[6..10] == b"MM\x00\x2A")
        {
            let slice_len = candidate.len().min(65_536);
            if label_prefix == "HEIC" {
                report.add_segment("HEIC Exif", slice_len.min(4096));
            }
            parse_exif_payload(&candidate[..slice_len], "EXIF", report);
            matches += 1;
        }
        offset = pos.saturating_add(6);
    }

    // 2. Scan ISO/IEC 23008-12 ExifDataBlock with exif_tiff_header_offset == 0 (no Exif\0\0 prefix)
    for tiff_sig in [&b"\0\0\0\0II\x2A\x00"[..], &b"\0\0\0\0MM\x00\x2A"[..]] {
        let mut off = 0usize;
        let mut cnt = 0usize;
        while cnt < MAX_CONTAINER_SCAN_MATCHES {
            let Some(rel) = find_subslice(&data[off..], tiff_sig) else {
                break;
            };
            let pos = off + rel + 4;
            let candidate = &data[pos..];
            let slice_len = candidate.len().min(65_536);
            if label_prefix == "HEIC" {
                report.add_segment("HEIC Exif", slice_len.min(4096));
            }
            parse_exif_payload(&candidate[..slice_len], "EXIF", report);
            cnt += 1;
            off = pos.saturating_add(4);
        }
    }

    // 3. Scan all <x:xmpmeta>...</x:xmpmeta> packets (avoiding HDR GainMap masking main photo XMP)
    let mut xmp_off = 0usize;
    let mut xmp_cnt = 0usize;
    while xmp_cnt < MAX_CONTAINER_SCAN_MATCHES {
        let Some(rel_start) = find_subslice(&data[xmp_off..], b"<x:xmpmeta") else {
            break;
        };
        let start = xmp_off + rel_start;
        let search_window = &data[start..data.len().min(start + MAX_EMBEDDED_PACKET_BYTES)];
        if let Some(rel_end) = find_subslice(search_window, b"</x:xmpmeta>") {
            let end = start + rel_end + b"</x:xmpmeta>".len();
            if label_prefix == "HEIC" {
                report.add_segment("HEIC XMP", end - start);
            }
            let xml = String::from_utf8_lossy(&data[start..end]);
            parse_xmp_packet(&xml, "XMP", report);
            xmp_off = end;
            xmp_cnt += 1;
        } else {
            break;
        }
    }

    // 4. Fallback: standalone <rdf:RDF>...</rdf:RDF> outside xmpmeta
    if xmp_cnt == 0 {
        if let Some(start) = find_subslice(data, b"<rdf:RDF") {
            let search_window = &data[start..data.len().min(start + MAX_EMBEDDED_PACKET_BYTES)];
            if let Some(rel_end) = find_subslice(search_window, b"</rdf:RDF>") {
                let end = start + rel_end + b"</rdf:RDF>".len();
                if label_prefix == "HEIC" {
                    report.add_segment("HEIC XMP", end - start);
                }
                let xml = String::from_utf8_lossy(&data[start..end]);
                parse_xmp_packet(&xml, "XMP", report);
            }
        }
    }

    // 5. C2PA JUMBF / UUID provenance boxes
    if find_subslice(data, b"jumb").is_some() || find_subslice(data, C2PA_UUID).is_some() {
        report.add_ai_tag("C2PA Content Credentials");
        report.add_tag(
            "ai",
            label_prefix,
            "C2PA / JUMBF",
            "Embedded C2PA provenance box",
        );
    }
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

#[wasm_bindgen]
pub fn inspect_image(data: &[u8]) -> Result<JsValue, JsValue> {
    let report = inspect_image_internal(data);
    serde_wasm_bindgen::to_value(&report)
        .map_err(|e| JsValue::from_str(&format!("Serialization error: {e}")))
}

#[wasm_bindgen]
pub fn strip_lossless(data: &[u8]) -> Result<Vec<u8>, JsValue> {
    strip_lossless_internal(data).map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn strip_lossless_with_options(data: &[u8], strip_icc: bool) -> Result<Vec<u8>, JsValue> {
    strip_lossless_with_options_internal(data, strip_icc).map_err(|e| JsValue::from_str(&e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::icc::crc32_png;
    use crate::model::RiskLevel;
    use crate::png::PNG_SIGNATURE;

    fn build_tiff_exif_sample() -> Vec<u8> {
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"II\x2A\x00");
        tiff.extend_from_slice(&8u32.to_le_bytes());

        let ifd0_count: u16 = 5;
        tiff.extend_from_slice(&ifd0_count.to_le_bytes());

        let ifd0_entries_start = tiff.len();
        tiff.resize(ifd0_entries_start + 5 * 12 + 4, 0);

        let make_off = tiff.len() as u32;
        tiff.extend_from_slice(b"Apple\0");

        let model_off = tiff.len() as u32;
        tiff.extend_from_slice(b"iPhone 15 Pro\0");

        let exif_ifd_off = tiff.len() as u32;
        tiff.extend_from_slice(&2u16.to_le_bytes());
        let exif_entries_start = tiff.len();
        tiff.resize(exif_entries_start + 2 * 12 + 4, 0);

        let dt_off = tiff.len() as u32;
        tiff.extend_from_slice(b"2026:08:14 18:42:11\0");

        let serial_off = tiff.len() as u32;
        tiff.extend_from_slice(b"F2L9X4K8Q\0");

        write_ifd_entry(&mut tiff, exif_entries_start, 0x9003, 2, 20, dt_off);
        write_ifd_entry(&mut tiff, exif_entries_start + 12, 0xA431, 2, 10, serial_off);

        let gps_ifd_off = tiff.len() as u32;
        tiff.extend_from_slice(&4u16.to_le_bytes());
        let gps_entries_start = tiff.len();
        tiff.resize(gps_entries_start + 4 * 12 + 4, 0);

        let lat_vals_off = tiff.len() as u32;
        push_rational(&mut tiff, 37, 1);
        push_rational(&mut tiff, 46, 1);
        push_rational(&mut tiff, 2964, 100);

        let lon_vals_off = tiff.len() as u32;
        push_rational(&mut tiff, 122, 1);
        push_rational(&mut tiff, 25, 1);
        push_rational(&mut tiff, 984, 100);

        write_ifd_entry_bytes(&mut tiff, gps_entries_start, 0x0001, 2, 2, *b"N\0\0\0");
        write_ifd_entry(&mut tiff, gps_entries_start + 12, 0x0002, 5, 3, lat_vals_off);
        write_ifd_entry_bytes(&mut tiff, gps_entries_start + 24, 0x0003, 2, 2, *b"W\0\0\0");
        write_ifd_entry(&mut tiff, gps_entries_start + 36, 0x0004, 5, 3, lon_vals_off);

        write_ifd_entry(&mut tiff, ifd0_entries_start, 0x010F, 2, 6, make_off);
        write_ifd_entry(&mut tiff, ifd0_entries_start + 12, 0x0110, 2, 14, model_off);
        write_ifd_entry(&mut tiff, ifd0_entries_start + 24, 0x0112, 3, 1, 6);
        write_ifd_entry(&mut tiff, ifd0_entries_start + 36, 0x8769, 4, 1, exif_ifd_off);
        write_ifd_entry(&mut tiff, ifd0_entries_start + 48, 0x8825, 4, 1, gps_ifd_off);

        tiff
    }

    fn write_ifd_entry(buf: &mut [u8], pos: usize, tag: u16, typ: u16, count: u32, val: u32) {
        buf[pos..pos + 2].copy_from_slice(&tag.to_le_bytes());
        buf[pos + 2..pos + 4].copy_from_slice(&typ.to_le_bytes());
        buf[pos + 4..pos + 8].copy_from_slice(&count.to_le_bytes());
        buf[pos + 8..pos + 12].copy_from_slice(&val.to_le_bytes());
    }

    fn write_ifd_entry_bytes(
        buf: &mut [u8],
        pos: usize,
        tag: u16,
        typ: u16,
        count: u32,
        val: [u8; 4],
    ) {
        buf[pos..pos + 2].copy_from_slice(&tag.to_le_bytes());
        buf[pos + 2..pos + 4].copy_from_slice(&typ.to_le_bytes());
        buf[pos + 4..pos + 8].copy_from_slice(&count.to_le_bytes());
        buf[pos + 8..pos + 12].copy_from_slice(&val);
    }

    fn push_rational(buf: &mut Vec<u8>, num: u32, den: u32) {
        buf.extend_from_slice(&num.to_le_bytes());
        buf.extend_from_slice(&den.to_le_bytes());
    }

    fn push_jpeg_segment(out: &mut Vec<u8>, marker: u8, payload: &[u8]) {
        out.push(0xFF);
        out.push(marker);
        let len = (payload.len() + 2) as u16;
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(payload);
    }

    fn push_png_chunk(out: &mut Vec<u8>, typ: &[u8; 4], payload: &[u8]) {
        out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        out.extend_from_slice(typ);
        out.extend_from_slice(payload);
        let crc = crc32_png(typ, payload);
        out.extend_from_slice(&crc.to_be_bytes());
    }

    fn build_valid_minimal_icc() -> Vec<u8> {
        let mut icc = vec![0u8; 136];
        icc[0..4].copy_from_slice(&136u32.to_be_bytes());
        icc[36..40].copy_from_slice(b"acsp");
        icc
    }

    #[test]
    fn jpeg_inspect_and_lossless_strip_leaves_zero_tags() {
        let mut jpeg = vec![0xFF, 0xD8];
        push_jpeg_segment(&mut jpeg, 0xE0, b"JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00");

        let mut app1_exif = b"Exif\0\0".to_vec();
        app1_exif.extend_from_slice(&build_tiff_exif_sample());
        push_jpeg_segment(&mut jpeg, 0xE1, &app1_exif);

        let mut app1_xmp = b"http://ns.adobe.com/xap/1.0/\0".to_vec();
        app1_xmp.extend_from_slice(
            br#"<x:xmpmeta><rdf:RDF><rdf:Description xmp:CreatorTool="Adobe Lightroom Classic"/></rdf:RDF></x:xmpmeta>"#,
        );
        push_jpeg_segment(&mut jpeg, 0xE1, &app1_xmp);

        push_jpeg_segment(&mut jpeg, 0xFE, b"Secret studio note");
        push_jpeg_segment(&mut jpeg, 0xC0, &[8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
        push_jpeg_segment(&mut jpeg, 0xDA, &[1, 1, 0, 0, 63, 0]);
        jpeg.extend_from_slice(&[0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD9]);

        let report = inspect_image_internal(&jpeg);
        assert_eq!(report.format, "jpeg");
        assert_eq!(report.risk_level, RiskLevel::High);
        assert_eq!(report.risk_label, "High Risk: GPS + Serial Exposed");
        assert_eq!(report.camera_make.as_deref(), Some("Apple"));
        assert_eq!(report.camera_model.as_deref(), Some("iPhone 15 Pro"));
        assert_eq!(report.serial_number.as_deref(), Some("F2L9X4K8Q"));
        assert_eq!(report.orientation, 6);
        assert_eq!(report.software.as_deref(), Some("Adobe Lightroom Classic"));
        let gps = report.gps.as_ref().expect("GPS parsed");
        assert!((gps.latitude - 37.7749).abs() < 0.001);
        assert!((gps.longitude + 122.4194).abs() < 0.001);

        let stripped = strip_lossless_internal(&jpeg).expect("strip succeeds");
        assert!(stripped.len() < jpeg.len());
        assert_eq!(&stripped[0..2], &[0xFF, 0xD8]);
        assert!(stripped.ends_with(&[0xFF, 0xD9]));
        assert!(stripped.windows(4).any(|w| w == [0x12, 0xFF, 0x00, 0x34]));

        let after = inspect_image_internal(&stripped);
        assert_eq!(after.total_tags, 0);
        assert!(after.segments_found.is_empty());
        assert_eq!(after.risk_level, RiskLevel::Clean);
    }

    #[test]
    fn jpeg_strips_jfif_thumbnail_jfxx_spoofed_icc_and_detects_post_eoi() {
        let mut jpeg = vec![0xFF, 0xD8];
        // JFIF with 1x1 RGB thumbnail (3 trailing RGB bytes)
        push_jpeg_segment(
            &mut jpeg,
            0xE0,
            b"JFIF\0\x01\x01\x00\x00\x01\x00\x01\x01\x01\xAA\xBB\xCC",
        );
        // JFXX extension
        push_jpeg_segment(&mut jpeg, 0xE0, b"JFXX\0\x10\xFF\xD8\xFF\xD9");
        // Spoofed ICC_PROFILE\0 without valid acsp header
        push_jpeg_segment(&mut jpeg, 0xE2, b"ICC_PROFILE\0\x01\x01SECRET_DATA");
        // Non-Adobe APP14
        push_jpeg_segment(&mut jpeg, 0xEE, b"CustomCovertPayload");
        // Minimal image + EOI
        push_jpeg_segment(&mut jpeg, 0xC0, &[8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
        push_jpeg_segment(&mut jpeg, 0xDA, &[1, 1, 0, 0, 63, 0]);
        jpeg.extend_from_slice(&[0x12, 0xFF, 0xD9]);
        // Motion Photo trailer after EOI with Exif GPS
        jpeg.extend_from_slice(b"\x00\x00\x00\x18ftypmp42Exif\0\0");
        jpeg.extend_from_slice(&build_tiff_exif_sample());

        let before = inspect_image_internal(&jpeg);
        assert!(before.gps.is_some());
        assert!(!before.has_icc_profile);
        assert!(before.segments_found.iter().any(|s| s.contains("Post-EOI")));
        assert!(before.segments_found.iter().any(|s| s.contains("Spoofed ICC")));

        let stripped = strip_lossless_internal(&jpeg).expect("strip succeeds");
        let after = inspect_image_internal(&stripped);
        assert_eq!(after.total_tags, 0);
        assert!(after.segments_found.is_empty());
        assert_eq!(after.risk_level, RiskLevel::Clean);
    }

    #[test]
    fn jpeg_preserves_valid_icc_profile_cleanly() {
        let mut jpeg = vec![0xFF, 0xD8];
        push_jpeg_segment(&mut jpeg, 0xE0, b"JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00");
        let mut app2 = b"ICC_PROFILE\0\x01\x01".to_vec();
        app2.extend_from_slice(&build_valid_minimal_icc());
        push_jpeg_segment(&mut jpeg, 0xE2, &app2);
        push_jpeg_segment(&mut jpeg, 0xC0, &[8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
        push_jpeg_segment(&mut jpeg, 0xDA, &[1, 1, 0, 0, 63, 0]);
        jpeg.extend_from_slice(&[0x12, 0xFF, 0xD9]);

        let before = inspect_image_internal(&jpeg);
        assert!(before.has_icc_profile);
        assert_eq!(before.total_tags, 0);

        let stripped = strip_lossless_internal(&jpeg).expect("strip succeeds");
        let after = inspect_image_internal(&stripped);
        assert!(after.has_icc_profile);
        assert_eq!(after.total_tags, 0);
        assert_eq!(after.risk_level, RiskLevel::Clean);
    }

    #[test]
    fn webp_strip_clears_vp8x_flags_anmf_covert_chunks_and_updates_riff_size() {
        let mut webp = Vec::new();
        webp.extend_from_slice(b"RIFF\0\0\0\0WEBP");

        webp.extend_from_slice(b"VP8X");
        webp.extend_from_slice(&10u32.to_le_bytes());
        webp.extend_from_slice(&[0x0C, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

        webp.extend_from_slice(b"VP8L");
        webp.extend_from_slice(&5u32.to_le_bytes());
        webp.extend_from_slice(&[0x2F, 0x00, 0x00, 0x00, 0x00, 0x00]);

        let tiff = build_tiff_exif_sample();
        webp.extend_from_slice(b"EXIF");
        webp.extend_from_slice(&(tiff.len() as u32).to_le_bytes());
        webp.extend_from_slice(&tiff);
        if tiff.len() & 1 == 1 {
            webp.push(0);
        }

        let xmp = br#"<x:xmpmeta xmp:CreatorTool="Midjourney v6"/>"#;
        webp.extend_from_slice(b"XMP ");
        webp.extend_from_slice(&(xmp.len() as u32).to_le_bytes());
        webp.extend_from_slice(xmp);
        if xmp.len() & 1 == 1 {
            webp.push(0);
        }

        // Covert LIST chunk
        webp.extend_from_slice(b"LIST");
        webp.extend_from_slice(&6u32.to_le_bytes());
        webp.extend_from_slice(b"SECRET");

        let riff_len = (webp.len() - 8) as u32;
        webp[4..8].copy_from_slice(&riff_len.to_le_bytes());
        // Post-RIFF trailing bytes
        webp.extend_from_slice(b"TRAILING_SECRET");

        let before = inspect_image_internal(&webp);
        assert_eq!(before.format, "webp");
        assert!(before.gps.is_some());
        assert!(before.ai_tags.iter().any(|t| t == "Midjourney"));
        assert!(before.segments_found.iter().any(|s| s.contains("LIST")));
        assert!(before.segments_found.iter().any(|s| s.contains("Post-RIFF")));

        let stripped = strip_lossless_internal(&webp).expect("webp strip succeeds");
        let declared_riff_size =
            u32::from_le_bytes([stripped[4], stripped[5], stripped[6], stripped[7]]) as usize;
        assert_eq!(declared_riff_size, stripped.len() - 8);
        assert_eq!(&stripped[12..16], b"VP8X");
        assert_eq!(stripped[20] & 0x0C, 0);

        let after = inspect_image_internal(&stripped);
        assert_eq!(after.total_tags, 0);
        assert!(after.segments_found.is_empty());
        assert_eq!(after.risk_level, RiskLevel::Clean);
    }

    #[test]
    fn png_strip_allowlist_ztxt_decompress_iccp_rename_and_clean_iend() {
        let mut png = PNG_SIGNATURE.to_vec();
        push_png_chunk(&mut png, b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
        push_png_chunk(&mut png, b"eXIf", &build_tiff_exif_sample());
        push_png_chunk(&mut png, b"tEXt", b"parameters\0masterpiece, Stable Diffusion XL");
        // zTXt with compressed XMP containing GPS
        let xmp_payload = br#"<x:xmpmeta exif:GPSLatitude="37,46.494N" exif:GPSLongitude="122,25.164W"/>"#;
        let compressed_xmp = miniz_oxide::deflate::compress_to_vec_zlib(xmp_payload, 6);
        let mut ztxt = b"XML:com.adobe.xmp\0\x00".to_vec();
        ztxt.extend_from_slice(&compressed_xmp);
        push_png_chunk(&mut png, b"zTXt", &ztxt);

        // Valid iCCP with identifying profile name
        let compressed_icc = miniz_oxide::deflate::compress_to_vec_zlib(&build_valid_minimal_icc(), 6);
        let mut iccp = b"John MacBook Display\0\x00".to_vec();
        iccp.extend_from_slice(&compressed_icc);
        push_png_chunk(&mut png, b"iCCP", &iccp);

        // Unlisted private/ancillary chunks (crop offset, Apple iDOT, digital signature)
        push_png_chunk(&mut png, b"oFFs", &[0, 0, 0, 100, 0, 0, 0, 200, 0]);
        push_png_chunk(&mut png, b"iDOT", &[1, 2, 3, 4]);
        push_png_chunk(&mut png, b"tIME", &[0x07, 0xEA, 8, 14, 10, 20, 30]);
        push_png_chunk(&mut png, b"IDAT", &[0x78, 0x9C, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]);
        // Non-empty covert IEND
        push_png_chunk(&mut png, b"IEND", b"COVERT_IEND_DATA");
        // Post-IEND trailer
        png.extend_from_slice(b"POST_IEND_SECRET");

        let before = inspect_image_internal(&png);
        assert_eq!(before.format, "png");
        assert!(before.has_icc_profile);
        assert!(before.segments_found.iter().any(|s| s == "oFFs"));
        assert!(before.segments_found.iter().any(|s| s == "iDOT"));
        assert!(before.segments_found.iter().any(|s| s.contains("iCCP")));
        assert!(before.segments_found.iter().any(|s| s.contains("IEND")));
        assert!(before.segments_found.iter().any(|s| s.contains("Post-IEND")));
        assert!(!before.ai_tags.is_empty());

        let stripped = strip_lossless_internal(&png).expect("png strip succeeds");
        let after = inspect_image_internal(&stripped);
        assert!(after.has_icc_profile);
        assert_eq!(after.total_tags, 0);
        assert!(after.segments_found.is_empty());
        assert_eq!(after.risk_level, RiskLevel::Clean);
    }

    #[test]
    fn tiff_srational_negative_gps_bidi_sanitization_and_32bit_overflow_safety() {
        // Test signed SRATIONAL (-33.8688, 151.2093) + Bidi RLO tag + 0xFFFFFFF8 offset
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"II\x2A\x00");
        tiff.extend_from_slice(&8u32.to_le_bytes());
        tiff.extend_from_slice(&3u16.to_le_bytes()); // IFD0: 3 entries
        let ifd0 = tiff.len();
        tiff.resize(ifd0 + 3 * 12 + 4, 0);

        let make_off = tiff.len() as u32;
        tiff.extend_from_slice("Canon\u{202E}gpj\0".as_bytes());

        let gps_off = tiff.len() as u32;
        tiff.extend_from_slice(&2u16.to_le_bytes());
        let gps_entries = tiff.len();
        tiff.resize(gps_entries + 2 * 12 + 4, 0);

        let lat_off = tiff.len() as u32;
        // SRATIONAL: -33 deg, 52 min, 7.68 sec
        tiff.extend_from_slice(&(-33i32).to_le_bytes());
        tiff.extend_from_slice(&1i32.to_le_bytes());
        tiff.extend_from_slice(&(52i32).to_le_bytes());
        tiff.extend_from_slice(&1i32.to_le_bytes());
        tiff.extend_from_slice(&(768i32).to_le_bytes());
        tiff.extend_from_slice(&100i32.to_le_bytes());

        let lon_off = tiff.len() as u32;
        tiff.extend_from_slice(&(151i32).to_le_bytes());
        tiff.extend_from_slice(&1i32.to_le_bytes());
        tiff.extend_from_slice(&(12i32).to_le_bytes());
        tiff.extend_from_slice(&1i32.to_le_bytes());
        tiff.extend_from_slice(&(3348i32).to_le_bytes());
        tiff.extend_from_slice(&100i32.to_le_bytes());

        write_ifd_entry(&mut tiff, gps_entries, 0x0002, 10, 3, lat_off);
        write_ifd_entry(&mut tiff, gps_entries + 12, 0x0004, 10, 3, lon_off);

        write_ifd_entry(&mut tiff, ifd0, 0x010F, 2, 12, make_off);
        // Type 13 (IFD pointer) for GPSIFD
        write_ifd_entry(&mut tiff, ifd0 + 12, 0x8825, 13, 1, gps_off);
        // Malicious 32-bit near-max offset in ImageDescription
        write_ifd_entry(&mut tiff, ifd0 + 24, 0x010E, 2, 10, 0xFFFF_FFF8);

        let mut report = MetadataReport::new("jpeg", tiff.len());
        parse_exif_payload(&tiff, "EXIF", &mut report);
        report.finalize();

        let gps = report.gps.expect("SRATIONAL negative GPS parsed");
        assert!((gps.latitude + 33.8688).abs() < 0.001);
        assert!((gps.longitude - 151.2093).abs() < 0.001);
        let make = report.camera_make.unwrap();
        assert!(!make.contains('\u{202E}'));
    }

    #[test]
    fn strip_icc_option_removes_icc_from_jpeg_png_and_webp() {
        let mut jpeg = vec![0xFF, 0xD8];
        push_jpeg_segment(&mut jpeg, 0xE0, b"JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00");
        let mut app2 = b"ICC_PROFILE\0\x01\x01".to_vec();
        app2.extend_from_slice(&build_valid_minimal_icc());
        push_jpeg_segment(&mut jpeg, 0xE2, &app2);
        push_jpeg_segment(&mut jpeg, 0xC0, &[8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
        push_jpeg_segment(&mut jpeg, 0xDA, &[1, 1, 0, 0, 63, 0]);
        jpeg.extend_from_slice(&[0x12, 0xFF, 0xD9]);

        let stripped_jpeg = strip_lossless_with_options_internal(&jpeg, true).expect("jpeg strip_icc");
        let after_jpeg = inspect_image_internal(&stripped_jpeg);
        assert!(!after_jpeg.has_icc_profile);
        assert_eq!(after_jpeg.total_tags, 0);

        let mut png = PNG_SIGNATURE.to_vec();
        push_png_chunk(&mut png, b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
        let compressed_icc = miniz_oxide::deflate::compress_to_vec_zlib(&build_valid_minimal_icc(), 6);
        let mut iccp = b"ICC\0\0".to_vec();
        iccp.extend_from_slice(&compressed_icc);
        push_png_chunk(&mut png, b"iCCP", &iccp);
        push_png_chunk(&mut png, b"IDAT", &[0x78, 0x9C, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]);
        push_png_chunk(&mut png, b"IEND", &[]);

        let stripped_png = strip_lossless_with_options_internal(&png, true).expect("png strip_icc");
        let after_png = inspect_image_internal(&stripped_png);
        assert!(!after_png.has_icc_profile);
        assert_eq!(after_png.total_tags, 0);
    }

    #[test]
    fn isobmff_detects_avif_and_extracts_ispe_dimensions() {
        let mut avif = Vec::new();
        // ftyp box (24 bytes): avif
        avif.extend_from_slice(&24u32.to_be_bytes());
        avif.extend_from_slice(b"ftypavif");
        avif.extend_from_slice(&0u32.to_be_bytes());
        avif.extend_from_slice(b"mif1miaf");
        // ispe box (20 bytes): 1920 x 1080
        avif.extend_from_slice(&20u32.to_be_bytes());
        avif.extend_from_slice(b"ispe");
        avif.extend_from_slice(&0u32.to_be_bytes());
        avif.extend_from_slice(&1920u32.to_be_bytes());
        avif.extend_from_slice(&1080u32.to_be_bytes());

        let report = inspect_image_internal(&avif);
        assert_eq!(report.format, "avif");
        assert_eq!(report.technical.width, Some(1920));
        assert_eq!(report.technical.height, Some(1080));
    }

    #[test]
    fn malformed_buffers_do_not_panic_and_reject_incomplete_streams() {
        for sample in [
            &[][..],
            &[0xFF, 0xD8, 0xFF, 0xE1, 0xFF, 0xFF][..],
            b"RIFF\x04\x00\x00\x00WEBPEXIF\xFF\xFF\xFF\xFF",
            b"\x89PNG\r\n\x1a\n\x00\x00\x01\x00eXIf",
            b"\x89PNG\r\n\x1a\n",
        ] {
            let _ = inspect_image_internal(sample);
            assert!(strip_lossless_internal(sample).is_err());
        }
    }
}
