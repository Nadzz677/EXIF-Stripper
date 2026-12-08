pub mod exif_tiff;
pub mod jpeg;
pub mod model;
pub mod png;
pub mod webp;
pub mod xmp_iptc;

use wasm_bindgen::prelude::*;

use crate::exif_tiff::parse_exif_payload;
use crate::jpeg::{inspect_jpeg, strip_jpeg};
use crate::model::MetadataReport;
use crate::png::{inspect_png, strip_png, PNG_SIGNATURE};
use crate::webp::{inspect_webp, strip_webp};
use crate::xmp_iptc::parse_xmp_packet;

pub fn detect_format(data: &[u8]) -> &'static str {
    if data.len() >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF {
        "jpeg"
    } else if data.len() >= 8 && &data[0..8] == PNG_SIGNATURE {
        "png"
    } else if data.len() >= 12 && &data[0..4] == b"RIFF" && &data[8..12] == b"WEBP" {
        "webp"
    } else if data.len() >= 12 && &data[4..8] == b"ftyp" {
        let brand = &data[8..12];
        if matches!(
            brand,
            b"heic" | b"heix" | b"hevc" | b"hevx" | b"mif1" | b"msf1" | b"avif"
        ) {
            "heic"
        } else {
            "unknown"
        }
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
        "heic" => inspect_heic(data, &mut report),
        _ => {}
    }

    report.finalize();
    report
}

pub fn strip_lossless_internal(data: &[u8]) -> Result<Vec<u8>, String> {
    match detect_format(data) {
        "jpeg" => strip_jpeg(data),
        "png" => strip_png(data),
        "webp" => strip_webp(data),
        "heic" => Err("HEIC requires client-side decoding before lossless stripping".to_string()),
        _ => Err("Unsupported image format".to_string()),
    }
}

fn inspect_heic(data: &[u8], report: &mut MetadataReport) {
    // Scan ISO BMFF container for embedded Exif\0\0 + TIFF header
    if let Some(pos) = find_subslice(data, b"Exif\0\0") {
        let candidate = &data[pos..];
        if candidate.len() >= 14
            && (&candidate[6..10] == b"II\x2A\x00" || &candidate[6..10] == b"MM\x00\x2A")
        {
            let approx_len = candidate.len().min(65_536);
            report.add_segment("HEIC Exif", approx_len);
            parse_exif_payload(&candidate[..approx_len], "EXIF", report);
        }
    }

    // Scan for embedded XMP packet
    if let Some(start) = find_subslice(data, b"<x:xmpmeta") {
        if let Some(rel_end) = find_subslice(&data[start..], b"</x:xmpmeta>") {
            let end = start + rel_end + b"</x:xmpmeta>".len();
            report.add_segment("HEIC XMP", end - start);
            let xml = String::from_utf8_lossy(&data[start..end]);
            parse_xmp_packet(&xml, "XMP", report);
        }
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::RiskLevel;

    fn build_tiff_exif_sample() -> Vec<u8> {
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"II\x2A\x00");
        tiff.extend_from_slice(&8u32.to_le_bytes());

        // IFD0 at offset 8: 5 entries -> 2 + 60 + 4 = 66 bytes (ends at 74)
        let ifd0_count: u16 = 5;
        tiff.extend_from_slice(&ifd0_count.to_le_bytes());

        // Reserve space for 5 entries + next_ifd (4 bytes)
        let ifd0_entries_start = tiff.len();
        tiff.resize(ifd0_entries_start + 5 * 12 + 4, 0);

        // Strings & sub-IFDs appended after offset 74
        let make_off = tiff.len() as u32;
        tiff.extend_from_slice(b"Apple\0");

        let model_off = tiff.len() as u32;
        tiff.extend_from_slice(b"iPhone 15 Pro\0");

        let exif_ifd_off = tiff.len() as u32;
        // ExifIFD: 2 entries -> DateTimeOriginal, BodySerialNumber
        tiff.extend_from_slice(&2u16.to_le_bytes());
        let exif_entries_start = tiff.len();
        tiff.resize(exif_entries_start + 2 * 12 + 4, 0);

        let dt_off = tiff.len() as u32;
        tiff.extend_from_slice(b"2026:08:14 18:42:11\0");

        let serial_off = tiff.len() as u32;
        tiff.extend_from_slice(b"F2L9X4K8Q\0");

        // Write ExifIFD entries
        write_ifd_entry(&mut tiff, exif_entries_start, 0x9003, 2, 20, dt_off);
        write_ifd_entry(&mut tiff, exif_entries_start + 12, 0xA431, 2, 10, serial_off);

        let gps_ifd_off = tiff.len() as u32;
        // GPSIFD: 4 entries -> LatRef, Lat, LonRef, Lon
        tiff.extend_from_slice(&4u16.to_le_bytes());
        let gps_entries_start = tiff.len();
        tiff.resize(gps_entries_start + 4 * 12 + 4, 0);

        let lat_vals_off = tiff.len() as u32;
        // 37 deg 46 min 29.64 sec -> ~37.7749
        push_rational(&mut tiff, 37, 1);
        push_rational(&mut tiff, 46, 1);
        push_rational(&mut tiff, 2964, 100);

        let lon_vals_off = tiff.len() as u32;
        // 122 deg 25 min 9.84 sec -> ~122.4194
        push_rational(&mut tiff, 122, 1);
        push_rational(&mut tiff, 25, 1);
        push_rational(&mut tiff, 984, 100);

        write_ifd_entry_bytes(&mut tiff, gps_entries_start, 0x0001, 2, 2, *b"N\0\0\0");
        write_ifd_entry(&mut tiff, gps_entries_start + 12, 0x0002, 5, 3, lat_vals_off);
        write_ifd_entry_bytes(&mut tiff, gps_entries_start + 24, 0x0003, 2, 2, *b"W\0\0\0");
        write_ifd_entry(&mut tiff, gps_entries_start + 36, 0x0004, 5, 3, lon_vals_off);

        // Write IFD0 entries
        write_ifd_entry(&mut tiff, ifd0_entries_start, 0x010F, 2, 6, make_off);
        write_ifd_entry(&mut tiff, ifd0_entries_start + 12, 0x0110, 2, 14, model_off);
        write_ifd_entry(&mut tiff, ifd0_entries_start + 24, 0x0112, 3, 1, 6); // Orientation = 6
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

    #[test]
    fn jpeg_inspect_and_lossless_strip_leaves_zero_tags() {
        let mut jpeg = vec![0xFF, 0xD8];
        // JFIF APP0 (should stay)
        push_jpeg_segment(&mut jpeg, 0xE0, b"JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00");

        // APP1 EXIF
        let mut app1_exif = b"Exif\0\0".to_vec();
        app1_exif.extend_from_slice(&build_tiff_exif_sample());
        push_jpeg_segment(&mut jpeg, 0xE1, &app1_exif);

        // APP1 XMP
        let mut app1_xmp = b"http://ns.adobe.com/xap/1.0/\0".to_vec();
        app1_xmp.extend_from_slice(
            br#"<x:xmpmeta><rdf:RDF><rdf:Description xmp:CreatorTool="Adobe Lightroom Classic"/></rdf:RDF></x:xmpmeta>"#,
        );
        push_jpeg_segment(&mut jpeg, 0xE1, &app1_xmp);

        // COM
        push_jpeg_segment(&mut jpeg, 0xFE, b"Secret studio note");

        // Minimal SOF0 + SOS + entropy bytes (including stuffed FF 00) + EOI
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
        // Ensure stuffed entropy byte sequence survived intact
        assert!(stripped.windows(4).any(|w| w == [0x12, 0xFF, 0x00, 0x34]));

        let after = inspect_image_internal(&stripped);
        assert_eq!(after.total_tags, 0);
        assert!(after.segments_found.is_empty());
        assert_eq!(after.risk_level, RiskLevel::Clean);
    }

    #[test]
    fn webp_strip_clears_vp8x_flags_and_updates_riff_size() {
        let mut webp = Vec::new();
        webp.extend_from_slice(b"RIFF\0\0\0\0WEBP");

        // VP8X chunk with EXIF (0x08) and XMP (0x04) bits set
        webp.extend_from_slice(b"VP8X");
        webp.extend_from_slice(&10u32.to_le_bytes());
        webp.extend_from_slice(&[0x0C, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

        // Minimal dummy VP8L chunk
        webp.extend_from_slice(b"VP8L");
        webp.extend_from_slice(&5u32.to_le_bytes());
        webp.extend_from_slice(&[0x2F, 0x00, 0x00, 0x00, 0x00, 0x00]); // padded to 6 bytes

        // EXIF chunk
        let tiff = build_tiff_exif_sample();
        webp.extend_from_slice(b"EXIF");
        webp.extend_from_slice(&(tiff.len() as u32).to_le_bytes());
        webp.extend_from_slice(&tiff);
        if tiff.len() & 1 == 1 {
            webp.push(0);
        }

        // XMP chunk (odd size to test padding)
        let xmp = br#"<x:xmpmeta xmp:CreatorTool="Midjourney v6"/>"#;
        webp.extend_from_slice(b"XMP ");
        webp.extend_from_slice(&(xmp.len() as u32).to_le_bytes());
        webp.extend_from_slice(xmp);
        if xmp.len() & 1 == 1 {
            webp.push(0);
        }

        let riff_len = (webp.len() - 8) as u32;
        webp[4..8].copy_from_slice(&riff_len.to_le_bytes());

        let before = inspect_image_internal(&webp);
        assert_eq!(before.format, "webp");
        assert!(before.gps.is_some());
        assert!(before.ai_tags.iter().any(|t| t == "Midjourney"));

        let stripped = strip_lossless_internal(&webp).expect("webp strip succeeds");
        let declared_riff_size =
            u32::from_le_bytes([stripped[4], stripped[5], stripped[6], stripped[7]]) as usize;
        assert_eq!(declared_riff_size, stripped.len() - 8);
        // VP8X flags at offset 20 should have 0x08 | 0x04 cleared
        assert_eq!(&stripped[12..16], b"VP8X");
        assert_eq!(stripped[20] & 0x0C, 0);

        let after = inspect_image_internal(&stripped);
        assert_eq!(after.total_tags, 0);
        assert_eq!(after.risk_level, RiskLevel::Clean);
    }

    #[test]
    fn png_strip_removes_exif_and_text_ai_chunks() {
        fn push_png_chunk(out: &mut Vec<u8>, typ: &[u8; 4], payload: &[u8]) {
            out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
            out.extend_from_slice(typ);
            out.extend_from_slice(payload);
            out.extend_from_slice(&[0xDE, 0xAD, 0xBE, 0xEF]);
        }

        let mut png = PNG_SIGNATURE.to_vec();
        push_png_chunk(&mut png, b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
        push_png_chunk(&mut png, b"eXIf", &build_tiff_exif_sample());
        push_png_chunk(&mut png, b"tEXt", b"parameters\0masterpiece, Stable Diffusion XL");
        push_png_chunk(&mut png, b"tIME", &[0x07, 0xEA, 8, 14, 10, 20, 30]);
        push_png_chunk(&mut png, b"IDAT", &[0x78, 0x9C, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]);
        push_png_chunk(&mut png, b"IEND", &[]);

        let before = inspect_image_internal(&png);
        assert_eq!(before.format, "png");
        assert!(before.total_tags >= 4);
        assert!(!before.ai_tags.is_empty());

        let stripped = strip_lossless_internal(&png).expect("png strip succeeds");
        let after = inspect_image_internal(&stripped);
        assert_eq!(after.total_tags, 0);
        assert_eq!(after.risk_level, RiskLevel::Clean);
    }

    #[test]
    fn malformed_buffers_do_not_panic() {
        for sample in [
            &[][..],
            &[0xFF, 0xD8, 0xFF, 0xE1, 0xFF, 0xFF][..],
            b"RIFF\x04\x00\x00\x00WEBPEXIF\xFF\xFF\xFF\xFF",
            b"\x89PNG\r\n\x1a\n\x00\x00\x01\x00eXIf",
        ] {
            let _ = inspect_image_internal(sample);
            let _ = strip_lossless_internal(sample);
        }
    }
}
