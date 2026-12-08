use crate::exif_tiff::parse_exif_payload;
use crate::model::{GpsData, MetadataReport};

const MAX_TEXT_SCAN_BYTES: usize = 256 * 1024;

const AI_KEYWORDS: &[(&str, &str)] = &[
    ("c2pa", "C2PA Content Credentials"),
    ("jumbf", "JUMBF Provenance"),
    ("midjourney", "Midjourney"),
    ("stable diffusion", "Stable Diffusion"),
    ("dall-e", "DALL-E"),
    ("adobe firefly", "Adobe Firefly"),
    ("comfyui", "ComfyUI"),
    ("automatic1111", "AUTOMATIC1111"),
    ("trainedalgorithmicmedia", "Trained Algorithmic Media"),
    ("generative ai", "Generative AI"),
];

pub fn parse_xmp_packet(xml: &str, source: &str, report: &mut MetadataReport) {
    let xml = truncate_utf8(xml, MAX_TEXT_SCAN_BYTES);
    if xml.trim().is_empty() {
        return;
    }

    if let Some(v) = extract_xmp_value(xml, "xmp:CreatorTool")
        .or_else(|| extract_xmp_value(xml, "photoshop:Software"))
        .or_else(|| extract_xmp_value(xml, "tiff:Software"))
    {
        report.set_software_if_empty(&v);
        report.add_tag("software", source, "CreatorTool / Software", &v);
    }

    if let Some(v) = extract_xmp_value(xml, "tiff:Make") {
        report.set_make_if_empty(&v);
        report.add_tag("camera", source, "XMP:Make", &v);
    }

    if let Some(v) = extract_xmp_value(xml, "tiff:Model") {
        report.set_model_if_empty(&v);
        report.add_tag("camera", source, "XMP:Model", &v);
    }

    if let Some(v) = extract_xmp_value(xml, "aux:SerialNumber")
        .or_else(|| extract_xmp_value(xml, "exifEX:BodySerialNumber"))
        .or_else(|| extract_xmp_value(xml, "exif:BodySerialNumber"))
    {
        report.set_serial_if_empty(&v);
        report.add_tag("serial", source, "XMP:SerialNumber", &v);
    }

    if let Some(v) = extract_xmp_value(xml, "exif:DateTimeOriginal")
        .or_else(|| extract_xmp_value(xml, "xmp:CreateDate"))
        .or_else(|| extract_xmp_value(xml, "photoshop:DateCreated"))
    {
        report.set_datetime_if_empty(&v);
        report.add_tag("datetime", source, "XMP:CreateDate", &v);
    }

    if let Some(v) = extract_xmp_value(xml, "aux:Lens")
        .or_else(|| extract_xmp_value(xml, "exifEX:LensModel"))
    {
        report.set_lens_if_empty(&v);
        report.add_tag("camera", source, "XMP:Lens", &v);
    }

    if let Some(v) = extract_xmp_value(xml, "Iptc4xmpCore:Location")
        .or_else(|| extract_xmp_value(xml, "photoshop:City"))
    {
        report.add_tag("gps", source, "XMP:Location", &v);
    }

    // Parse XMP GPSLatitude / GPSLongitude
    let xmp_lat = extract_xmp_value(xml, "exif:GPSLatitude").and_then(|s| parse_xmp_gps_coord(&s));
    let xmp_lon = extract_xmp_value(xml, "exif:GPSLongitude").and_then(|s| parse_xmp_gps_coord(&s));
    if let (Some(lat), Some(lon)) = (xmp_lat, xmp_lon) {
        if (-90.0..=90.0).contains(&lat) && (-180.0..=180.0).contains(&lon) {
            let lat_hemi = if lat < 0.0 { 'S' } else { 'N' };
            let lon_hemi = if lon < 0.0 { 'W' } else { 'E' };
            let formatted = format!(
                "{:.4}° {}, {:.4}° {}",
                lat.abs(),
                lat_hemi,
                lon.abs(),
                lon_hemi
            );
            report.add_tag("gps", source, "XMP:GPSCoordinates", &formatted);
            if report.gps.is_none() {
                report.gps = Some(GpsData {
                    latitude: lat,
                    longitude: lon,
                    altitude: None,
                    formatted,
                });
            }
        }
    }

    if let Some(v) = extract_xmp_value(xml, "dc:creator") {
        report.add_tag("author", source, "XMP:Creator", &v);
    }
    if let Some(v) = extract_xmp_value(xml, "dc:rights") {
        report.add_tag("author", source, "XMP:Rights", &v);
    }
    if let Some(v) = extract_xmp_value(xml, "dc:description") {
        detect_ai_markers(&v, source, report);
        report.add_tag("other", source, "XMP:Description", &v);
    }
    if let Some(v) = extract_xmp_value(xml, "xmpMM:DocumentID") {
        report.add_tag("serial", source, "XMP:DocumentID", &v);
    }
    if let Some(v) = extract_xmp_value(xml, "xmpMM:InstanceID") {
        report.add_tag("serial", source, "XMP:InstanceID", &v);
    }

    if let Some(v) = extract_xmp_value(xml, "Iptc4xmpExt:DigitalSourceType") {
        report.add_tag("ai", source, "DigitalSourceType", &v);
        report.add_ai_tag("DigitalSourceType");
    }

    detect_ai_markers(xml, source, report);

    if report.tags.iter().all(|t| t.source != source) {
        report.add_tag("other", source, "XMP Packet", "Embedded XMP metadata block");
    }
}

pub fn parse_iptc_app13(data: &[u8], report: &mut MetadataReport) {
    let source = "APP13 (IPTC)";
    let mut found_any = false;

    if data.starts_with(b"Photoshop 3.0\0") {
        let mut pos = 14usize;
        while pos + 12 <= data.len() {
            if &data[pos..pos + 4] != b"8BIM" {
                break;
            }
            let res_id = u16::from_be_bytes([data[pos + 4], data[pos + 5]]);
            let name_len = data[pos + 6] as usize;
            let name_field_len = 1usize + name_len + ((1 + name_len) & 1);
            let Some(size_off) = pos.checked_add(6).and_then(|v| v.checked_add(name_field_len))
            else {
                break;
            };
            let Some(size_slice) = data.get(size_off..size_off.saturating_add(4)) else {
                break;
            };
            let res_size = u32::from_be_bytes([
                size_slice[0],
                size_slice[1],
                size_slice[2],
                size_slice[3],
            ]) as usize;
            let payload_start = size_off + 4;
            let Some(payload) = data.get(payload_start..payload_start.saturating_add(res_size))
            else {
                break;
            };

            match res_id {
                0x0404 => {
                    if parse_iptc_naa_datasets(payload, source, report) {
                        found_any = true;
                    }
                }
                0x0409 | 0x040C => {
                    report.add_tag(
                        "other",
                        source,
                        "Photoshop Embedded Thumbnail",
                        &format!("{res_size} bytes"),
                    );
                    found_any = true;
                }
                0x0422 => {
                    parse_exif_payload(payload, "8BIM EXIF", report);
                    found_any = true;
                }
                0x0424 => {
                    let xml = String::from_utf8_lossy(payload);
                    parse_xmp_packet(&xml, "8BIM XMP", report);
                    found_any = true;
                }
                _ => {}
            }

            let padded = res_size.saturating_add(res_size & 1);
            pos = match payload_start.checked_add(padded) {
                Some(next) => next,
                None => break,
            };
        }
    } else {
        found_any = parse_iptc_naa_datasets(data, source, report);
    }

    if !found_any {
        report.add_tag(
            "other",
            source,
            "Photoshop / IPTC",
            "Embedded 8BIM / IPTC resource block",
        );
    }
}

fn parse_iptc_naa_datasets(data: &[u8], source: &str, report: &mut MetadataReport) -> bool {
    let mut found_dataset = false;
    let mut i = 0usize;
    let mut parsed_count = 0usize;

    while i + 5 <= data.len() && parsed_count < 512 {
        if data[i] == 0x1C && data[i + 1] == 0x02 {
            let dataset = data[i + 2];
            let raw_len = u16::from_be_bytes([data[i + 3], data[i + 4]]);
            let (len, start) = if raw_len & 0x8000 == 0 {
                (raw_len as usize, i + 5)
            } else {
                let ext_bytes = (raw_len & 0x7FFF) as usize;
                let Some(ext_slice) = data.get(i + 5..i + 5 + ext_bytes) else {
                    break;
                };
                if ext_bytes == 0 || ext_bytes > 4 {
                    i += 1;
                    continue;
                }
                let mut len_val = 0usize;
                for &b in ext_slice {
                    len_val = (len_val << 8) | (b as usize);
                }
                (len_val, i + 5 + ext_bytes)
            };

            if let Some(val_bytes) = data.get(start..start.saturating_add(len)) {
                let text = String::from_utf8_lossy(val_bytes).trim().to_string();
                if !text.is_empty() {
                    let (category, name) = match dataset {
                        25 => ("other", "IPTC:Keywords"),
                        55 => ("datetime", "IPTC:DateCreated"),
                        80 => ("author", "IPTC:Byline"),
                        90 => ("gps", "IPTC:City"),
                        95 => ("gps", "IPTC:ProvinceState"),
                        101 => ("gps", "IPTC:Country"),
                        116 => ("author", "IPTC:CopyrightNotice"),
                        120 => ("other", "IPTC:Caption"),
                        _ => ("other", "IPTC:Tag"),
                    };
                    report.add_tag(category, source, name, &text);
                    found_dataset = true;
                    parsed_count += 1;
                }
                i = match start.checked_add(len) {
                    Some(next) => next,
                    None => break,
                };
                continue;
            }
        }
        i += 1;
    }

    found_dataset
}

pub fn parse_jpeg_comment(data: &[u8], report: &mut MetadataReport) {
    let slice = &data[..data.len().min(MAX_TEXT_SCAN_BYTES)];
    let text = String::from_utf8_lossy(slice)
        .trim_matches('\0')
        .trim()
        .to_string();
    let display = if text.is_empty() {
        format!("{} bytes binary comment", data.len())
    } else {
        detect_ai_markers(&text, "COM", report);
        text
    };
    report.add_tag("other", "COM", "Comment", &display);
}

pub fn detect_ai_markers(text: &str, source: &str, report: &mut MetadataReport) {
    let bounded = truncate_utf8(text, MAX_TEXT_SCAN_BYTES).as_bytes();
    for &(needle, label) in AI_KEYWORDS {
        if contains_ascii_case_insensitive(bounded, needle.as_bytes()) {
            report.add_ai_tag(label);
            report.add_tag("ai", source, "AI / Provenance", label);
        }
    }
    if contains_ascii_case_insensitive(bounded, b"steps:")
        && contains_ascii_case_insensitive(bounded, b"sampler:")
    {
        report.add_ai_tag("Stable Diffusion Parameters");
        report.add_tag("ai", source, "AI / Provenance", "Stable Diffusion Parameters");
    }
}

fn contains_ascii_case_insensitive(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty()
        && haystack.len() >= needle.len()
        && haystack
            .windows(needle.len())
            .any(|w| w.eq_ignore_ascii_case(needle))
}

fn parse_xmp_gps_coord(raw: &str) -> Option<f64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dec) = s.parse::<f64>() {
        return dec.is_finite().then_some(dec);
    }

    let last = s.chars().last()?;
    let hemi_sign = match last {
        'S' | 's' | 'W' | 'w' => -1.0,
        'N' | 'n' | 'E' | 'e' => 1.0,
        _ => return None,
    };
    let body = s[..s.len() - last.len_utf8()].trim();
    let parts: Vec<f64> = body
        .split(',')
        .filter_map(|p| p.trim().parse::<f64>().ok())
        .collect();
    if parts.is_empty() || parts.len() > 3 || parts.iter().any(|v| !v.is_finite()) {
        return None;
    }
    let deg = parts[0].abs();
    let min = parts.get(1).copied().unwrap_or(0.0).abs();
    let sec = parts.get(2).copied().unwrap_or(0.0).abs();
    Some(hemi_sign * (deg + min / 60.0 + sec / 3600.0))
}

pub fn extract_xmp_value(xml: &str, tag: &str) -> Option<String> {
    // 1. Element syntax: <tag>...</tag> or <tag attr="...">...</tag>
    let open_prefix = format!("<{tag}");
    let close_tag = format!("</{tag}>");
    if let Some(start_idx) = xml.find(&open_prefix) {
        let after_prefix = &xml[start_idx + open_prefix.len()..];
        let is_exact_tag = after_prefix
            .chars()
            .next()
            .is_some_and(|c| c == '>' || c.is_whitespace());
        if is_exact_tag {
            if let Some(gt_rel) = after_prefix.find('>') {
                let is_self_closing = gt_rel > 0 && after_prefix.as_bytes()[gt_rel - 1] == b'/';
                if !is_self_closing {
                    let inner = &after_prefix[gt_rel + 1..];
                    if let Some(end_idx) = inner.find(&close_tag) {
                        let content = inner[..end_idx].trim();
                        if !content.is_empty() {
                            if !content.starts_with('<') {
                                return Some(content.to_string());
                            }
                            if let Some(li_val) = extract_rdf_li_text(content) {
                                return Some(li_val);
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Attribute syntax: tag="val" or tag='val'
    let attr_eq = format!("{tag}=\"");
    if let Some(start_idx) = xml.find(&attr_eq) {
        let after_eq = &xml[start_idx + attr_eq.len()..];
        if let Some(end_idx) = after_eq.find('"') {
            let val = after_eq[..end_idx].trim();
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }

    let attr_sq = format!("{tag}='");
    if let Some(start_idx) = xml.find(&attr_sq) {
        let after_eq = &xml[start_idx + attr_sq.len()..];
        if let Some(end_idx) = after_eq.find('\'') {
            let val = after_eq[..end_idx].trim();
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }

    None
}

fn extract_rdf_li_text(xml_fragment: &str) -> Option<String> {
    let li_start = xml_fragment.find("<rdf:li")?;
    let after_li = &xml_fragment[li_start + "<rdf:li".len()..];
    let gt = after_li.find('>')?;
    let body = &after_li[gt + 1..];
    let end = body.find("</rdf:li>")?;
    let val = body[..end].trim();
    if val.is_empty() || val.starts_with('<') {
        None
    } else {
        Some(val.to_string())
    }
}

fn truncate_utf8(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}
