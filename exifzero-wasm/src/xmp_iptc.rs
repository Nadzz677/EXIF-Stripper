use crate::model::MetadataReport;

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
    let mut found_dataset = false;
    let mut i = 0;

    while i + 5 <= data.len() {
        if data[i] == 0x1C && data[i + 1] == 0x02 {
            let dataset = data[i + 2];
            let len = u16::from_be_bytes([data[i + 3], data[i + 4]]) as usize;
            let start = i + 5;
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
                }
                i = start + len;
                continue;
            }
        }
        i += 1;
    }

    if !found_dataset {
        report.add_tag("other", source, "Photoshop / IPTC", "Embedded 8BIM / IPTC resource block");
    }
}

pub fn parse_jpeg_comment(data: &[u8], report: &mut MetadataReport) {
    let text = String::from_utf8_lossy(data)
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
    let lower = text.to_ascii_lowercase();
    for &(needle, label) in AI_KEYWORDS {
        if lower.contains(needle) {
            report.add_ai_tag(label);
            report.add_tag("ai", source, "AI / Provenance", label);
        }
    }
}

pub fn extract_xmp_value(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    if let Some(start_idx) = xml.find(&open) {
        let after_open = &xml[start_idx + open.len()..];
        if let Some(end_idx) = after_open.find(&close) {
            let val = after_open[..end_idx].trim();
            if !val.is_empty() && !val.starts_with('<') {
                return Some(val.to_string());
            }
        }
    }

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
