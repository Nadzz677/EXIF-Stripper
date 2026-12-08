use crate::model::{GpsData, MetadataReport};
use crate::xmp_iptc::{detect_ai_markers, parse_xmp_packet};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Endian {
    Little,
    Big,
}

#[derive(Default)]
struct GpsBuilder {
    lat_ref: Option<String>,
    lat_dms: Option<[f64; 3]>,
    lon_ref: Option<String>,
    lon_dms: Option<[f64; 3]>,
    alt_ref: Option<u8>,
    alt: Option<f64>,
}

/// Parses a TIFF/EXIF payload (with or without a leading `Exif\0\0` header).
pub fn parse_exif_payload(raw: &[u8], source: &str, report: &mut MetadataReport) {
    let tiff = if raw.starts_with(b"Exif\0\0") {
        &raw[6..]
    } else {
        raw
    };

    if tiff.len() < 8 {
        return;
    }

    let endian = match &tiff[0..4] {
        b"II\x2A\x00" => Endian::Little,
        b"MM\x00\x2A" => Endian::Big,
        _ => return,
    };

    let Some(ifd0_offset) = read_u32(tiff, 4, endian).map(|v| v as usize) else {
        return;
    };

    let mut visited = Vec::with_capacity(8);
    let mut exif_ifd_offset = None;
    let mut gps_ifd_offset = None;

    let ifd1_offset = parse_ifd(
        tiff,
        ifd0_offset,
        endian,
        report,
        &mut visited,
        |tag, typ, count, val_bytes, tiff_buf, rep| match tag {
            0x010E => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                    detect_ai_markers(&s, source, rep);
                    rep.add_tag("other", source, "ImageDescription", &s);
                }
            }
            0x010F => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                    rep.set_make_if_empty(&s);
                    rep.add_tag("camera", source, "Make", &s);
                }
            }
            0x0110 => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                    rep.set_model_if_empty(&s);
                    rep.add_tag("camera", source, "Model", &s);
                }
            }
            0x0112 => {
                if let Some(orient) = read_int_flexible(typ, count, val_bytes, endian) {
                    if (1..=8).contains(&orient) {
                        rep.orientation = orient as u16;
                        rep.add_tag("camera", source, "Orientation", &orient.to_string());
                    }
                }
            }
            0x0131 => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                    rep.set_software_if_empty(&s);
                    rep.add_tag("software", source, "Software", &s);
                }
            }
            0x0132 => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                    rep.set_datetime_if_empty(&s);
                    rep.add_tag("datetime", source, "DateTime", &s);
                }
            }
            0x013B => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                    rep.add_tag("author", source, "Artist", &s);
                }
            }
            0x013C => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                    rep.add_tag("camera", source, "HostComputer", &s);
                }
            }
            0x02BC => {
                if let Some(slice) = resolve_data_slice(tiff_buf, 1, count, val_bytes, endian) {
                    let xml = String::from_utf8_lossy(slice);
                    parse_xmp_packet(&xml, "TIFF XMLPacket", rep);
                }
            }
            0x8298 => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                    rep.add_tag("author", source, "Copyright", &s);
                }
            }
            0x9C9B..=0x9C9F => {
                if let Some(s) = read_utf16le_xp(tiff_buf, typ, count, val_bytes, endian) {
                    let name = match tag {
                        0x9C9B => "XPTitle",
                        0x9C9C => "XPComment",
                        0x9C9D => "XPAuthor",
                        0x9C9E => "XPKeywords",
                        _ => "XPSubject",
                    };
                    let cat = if tag == 0x9C9D { "author" } else { "other" };
                    detect_ai_markers(&s, source, rep);
                    rep.add_tag(cat, source, name, &s);
                }
            }
            0xC62F => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                    rep.set_serial_if_empty(&s);
                    rep.add_tag("serial", source, "CameraSerialNumber", &s);
                }
            }
            0x8769 => {
                if let Some(ptr) = read_int_flexible(typ, count, val_bytes, endian) {
                    exif_ifd_offset = Some(ptr as usize);
                }
            }
            0x8825 => {
                if let Some(ptr) = read_int_flexible(typ, count, val_bytes, endian) {
                    gps_ifd_offset = Some(ptr as usize);
                }
            }
            _ => {}
        },
    );

    if let Some(offset) = exif_ifd_offset {
        parse_ifd(
            tiff,
            offset,
            endian,
            report,
            &mut visited,
            |tag, typ, count, val_bytes, tiff_buf, rep| match tag {
                0x9003 => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        let clean = crate::model::sanitize_text(&s, 180);
                        if !clean.is_empty() {
                            rep.date_time = Some(clean);
                        }
                        rep.add_tag("datetime", source, "DateTimeOriginal", &s);
                    }
                }
                0x9004 => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        rep.set_datetime_if_empty(&s);
                        rep.add_tag("datetime", source, "DateTimeDigitized", &s);
                    }
                }
                0x9010..=0x9012 => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        let name = match tag {
                            0x9010 => "OffsetTime",
                            0x9011 => "OffsetTimeOriginal",
                            _ => "OffsetTimeDigitized",
                        };
                        rep.add_tag("datetime", source, name, &s);
                    }
                }
                0x927C => {
                    rep.has_maker_note = true;
                    rep.add_tag(
                        "camera",
                        source,
                        "MakerNote",
                        &format!("{count} bytes (vendor-specific data)"),
                    );
                }
                0x9286 => {
                    if let Some(s) = read_user_comment(tiff_buf, count, val_bytes, endian) {
                        detect_ai_markers(&s, source, rep);
                        rep.add_tag("other", source, "UserComment", &s);
                    }
                }
                0xA420 => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        rep.add_tag("serial", source, "ImageUniqueID", &s);
                    }
                }
                0xA430 => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        rep.add_tag("author", source, "CameraOwnerName", &s);
                    }
                }
                0xA431 => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        rep.set_serial_if_empty(&s);
                        rep.add_tag("serial", source, "BodySerialNumber", &s);
                    }
                }
                0xA433 => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        rep.add_tag("camera", source, "LensMake", &s);
                    }
                }
                0xA434 => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        rep.set_lens_if_empty(&s);
                        rep.add_tag("camera", source, "LensModel", &s);
                    }
                }
                0xA435 => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        rep.set_serial_if_empty(&s);
                        rep.add_tag("serial", source, "LensSerialNumber", &s);
                    }
                }
                _ => {}
            },
        );
    }

    if let Some(offset) = gps_ifd_offset {
        parse_gps_ifd(tiff, offset, endian, source, report, &mut visited);
    }

    // Traverse IFD1 (embedded preview thumbnail & potential secondary tags)
    if let Some(ifd1_off) = ifd1_offset {
        let mut ifd1_gps = None;
        let mut thumb_bytes = None;
        parse_ifd(
            tiff,
            ifd1_off,
            endian,
            report,
            &mut visited,
            |tag, typ, count, val_bytes, tiff_buf, rep| match tag {
                0x0201 | 0x0202 | 0x0117 => {
                    if let Some(val) = read_int_flexible(typ, count, val_bytes, endian) {
                        if val > 0 && (tag == 0x0202 || tag == 0x0117) {
                            thumb_bytes = Some(val);
                        } else if val > 0 && thumb_bytes.is_none() {
                            thumb_bytes = Some(0);
                        }
                    }
                }
                0x010F => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        rep.set_make_if_empty(&s);
                        rep.add_tag("camera", source, "IFD1:Make", &s);
                    }
                }
                0x0110 => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        rep.set_model_if_empty(&s);
                        rep.add_tag("camera", source, "IFD1:Model", &s);
                    }
                }
                0x8825 => {
                    if let Some(ptr) = read_int_flexible(typ, count, val_bytes, endian) {
                        ifd1_gps = Some(ptr as usize);
                    }
                }
                _ => {}
            },
        );

        if let Some(sz) = thumb_bytes {
            let desc = if sz > 0 {
                format!("Embedded EXIF preview thumbnail ({sz} bytes)")
            } else {
                "Embedded EXIF preview thumbnail".to_string()
            };
            report.add_tag("other", source, "EmbeddedThumbnail", &desc);
        }

        if let Some(offset) = ifd1_gps {
            parse_gps_ifd(tiff, offset, endian, source, report, &mut visited);
        }
    }
}

fn parse_gps_ifd(
    tiff: &[u8],
    offset: usize,
    endian: Endian,
    source: &str,
    report: &mut MetadataReport,
    visited: &mut Vec<usize>,
) {
    let mut gps = GpsBuilder::default();
    parse_ifd(
        tiff,
        offset,
        endian,
        report,
        visited,
        |tag, typ, count, val_bytes, tiff_buf, rep| match tag {
            0x0001 => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                    gps.lat_ref = Some(s.to_ascii_uppercase());
                }
            }
            0x0002 => {
                if let Some(dms) = read_rational_triplet(tiff_buf, typ, count, val_bytes, endian) {
                    gps.lat_dms = Some(dms);
                }
            }
            0x0003 => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                    gps.lon_ref = Some(s.to_ascii_uppercase());
                }
            }
            0x0004 => {
                if let Some(dms) = read_rational_triplet(tiff_buf, typ, count, val_bytes, endian) {
                    gps.lon_dms = Some(dms);
                }
            }
            0x0005 => {
                if typ == 1 && count >= 1 {
                    gps.alt_ref = val_bytes.first().copied();
                }
            }
            0x0006 => {
                if let Some(alt) = read_single_rational(tiff_buf, typ, count, val_bytes, endian) {
                    gps.alt = Some(alt);
                }
            }
            0x001D => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                    rep.add_tag("gps", source, "GPSDateStamp", &s);
                }
            }
            _ => {}
        },
    );

    if let (Some(lat_dms), Some(lon_dms)) = (gps.lat_dms, gps.lon_dms) {
        let mut lat = dms_to_decimal(lat_dms);
        let mut lon = dms_to_decimal(lon_dms);
        let lat_ref = gps.lat_ref.as_deref().unwrap_or("");
        let lon_ref = gps.lon_ref.as_deref().unwrap_or("");

        if lat_ref.starts_with('S') {
            lat = -lat.abs();
        } else if lat_ref.starts_with('N') {
            lat = lat.abs();
        }

        if lon_ref.starts_with('W') {
            lon = -lon.abs();
        } else if lon_ref.starts_with('E') {
            lon = lon.abs();
        }

        if lat.is_finite()
            && lon.is_finite()
            && (-90.0..=90.0).contains(&lat)
            && (-180.0..=180.0).contains(&lon)
        {
            let altitude = gps.alt.filter(|a| a.is_finite()).map(|a| {
                if gps.alt_ref == Some(1) {
                    -a.abs()
                } else {
                    a
                }
            });
            let lat_hemi = if lat < 0.0 { 'S' } else { 'N' };
            let lon_hemi = if lon < 0.0 { 'W' } else { 'E' };
            let formatted = format!(
                "{:.4}° {}, {:.4}° {}",
                lat.abs(),
                lat_hemi,
                lon.abs(),
                lon_hemi
            );
            report.add_tag("gps", source, "GPSCoordinates", &formatted);
            if let Some(alt) = altitude {
                report.add_tag("gps", source, "GPSAltitude", &format!("{alt:.1} m"));
            }
            report.gps = Some(GpsData {
                latitude: lat,
                longitude: lon,
                altitude,
                formatted,
            });
        }
    }
}

fn parse_ifd<F>(
    tiff: &[u8],
    offset: usize,
    endian: Endian,
    report: &mut MetadataReport,
    visited: &mut Vec<usize>,
    mut on_entry: F,
) -> Option<usize>
where
    F: FnMut(u16, u16, u32, &[u8], &[u8], &mut MetadataReport),
{
    if offset >= tiff.len() || visited.contains(&offset) || visited.len() >= 16 {
        return None;
    }
    visited.push(offset);

    let entry_count = read_u16(tiff, offset, endian)?;
    let entries_start = offset.checked_add(2)?;
    let max_entries = tiff.len().saturating_sub(entries_start) / 12;
    let count_clamped = (entry_count as usize).min(max_entries).min(512);

    for i in 0..count_clamped {
        let entry_off = entries_start.checked_add(i.checked_mul(12)?)?;
        let entry_end = entry_off.checked_add(12)?;
        let Some(entry) = tiff.get(entry_off..entry_end) else {
            break;
        };
        let Some(tag) = read_u16(entry, 0, endian) else {
            continue;
        };
        let Some(typ) = read_u16(entry, 2, endian) else {
            continue;
        };
        let Some(count) = read_u32(entry, 4, endian) else {
            continue;
        };
        let val_bytes = &entry[8..12];
        on_entry(tag, typ, count, val_bytes, tiff, report);
    }

    let full_ifd_bytes = (entry_count as usize).checked_mul(12)?;
    let next_ptr_off = entries_start.checked_add(full_ifd_bytes)?;
    let next_off = read_u32(tiff, next_ptr_off, endian)? as usize;
    if next_off == 0 {
        None
    } else {
        Some(next_off)
    }
}

fn dms_to_decimal(dms: [f64; 3]) -> f64 {
    let sign = if dms[0] < 0.0 || dms[1] < 0.0 || dms[2] < 0.0 {
        -1.0
    } else {
        1.0
    };
    sign * (dms[0].abs() + (dms[1].abs() / 60.0) + (dms[2].abs() / 3600.0))
}

fn read_u16(buf: &[u8], offset: usize, endian: Endian) -> Option<u16> {
    let end = offset.checked_add(2)?;
    let slice = buf.get(offset..end)?;
    let arr: [u8; 2] = slice.try_into().ok()?;
    Some(match endian {
        Endian::Little => u16::from_le_bytes(arr),
        Endian::Big => u16::from_be_bytes(arr),
    })
}

fn read_u32(buf: &[u8], offset: usize, endian: Endian) -> Option<u32> {
    let end = offset.checked_add(4)?;
    let slice = buf.get(offset..end)?;
    let arr: [u8; 4] = slice.try_into().ok()?;
    Some(match endian {
        Endian::Little => u32::from_le_bytes(arr),
        Endian::Big => u32::from_be_bytes(arr),
    })
}

fn read_int_flexible(typ: u16, count: u32, val_bytes: &[u8], endian: Endian) -> Option<u32> {
    if count < 1 {
        return None;
    }
    match typ {
        1 => val_bytes.first().map(|&b| b as u32),
        3 => read_u16(val_bytes, 0, endian).map(|v| v as u32),
        4 | 13 => read_u32(val_bytes, 0, endian),
        _ => None,
    }
}

fn resolve_data_slice<'a>(
    tiff: &'a [u8],
    unit_size: usize,
    count: u32,
    val_bytes: &'a [u8],
    endian: Endian,
) -> Option<&'a [u8]> {
    let total_bytes = unit_size.checked_mul(count as usize)?;
    if total_bytes == 0 || total_bytes > 256 * 1024 {
        return None;
    }
    if total_bytes <= 4 {
        val_bytes.get(..total_bytes)
    } else {
        let offset = read_u32(val_bytes, 0, endian)? as usize;
        tiff.get(offset..offset.checked_add(total_bytes)?)
    }
}

fn read_ascii(
    tiff: &[u8],
    typ: u16,
    count: u32,
    val_bytes: &[u8],
    endian: Endian,
) -> Option<String> {
    if typ != 2 && typ != 1 {
        return None;
    }
    let slice = resolve_data_slice(tiff, 1, count, val_bytes, endian)?;
    let end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
    let s = String::from_utf8_lossy(&slice[..end]).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn decode_utf16_bytes(bytes: &[u8], endian: Endian) -> Option<String> {
    if bytes.len() < 2 {
        return None;
    }
    let (use_be, body) = if bytes.starts_with(&[0xFE, 0xFF]) {
        (true, &bytes[2..])
    } else if bytes.starts_with(&[0xFF, 0xFE]) {
        (false, &bytes[2..])
    } else {
        let be_zeros = bytes.iter().step_by(2).filter(|&&b| b == 0).count();
        let le_zeros = bytes.iter().skip(1).step_by(2).filter(|&&b| b == 0).count();
        if be_zeros > le_zeros {
            (true, bytes)
        } else if le_zeros > be_zeros {
            (false, bytes)
        } else {
            (endian == Endian::Big, bytes)
        }
    };

    let mut units = Vec::with_capacity(body.len() / 2);
    for pair in body.chunks_exact(2) {
        let code = if use_be {
            u16::from_be_bytes([pair[0], pair[1]])
        } else {
            u16::from_le_bytes([pair[0], pair[1]])
        };
        if code == 0 {
            break;
        }
        units.push(code);
    }
    let s = String::from_utf16_lossy(&units).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn read_utf16le_xp(
    tiff: &[u8],
    typ: u16,
    count: u32,
    val_bytes: &[u8],
    endian: Endian,
) -> Option<String> {
    if typ != 1 && typ != 2 {
        return None;
    }
    let slice = resolve_data_slice(tiff, 1, count, val_bytes, endian)?;
    decode_utf16_bytes(slice, Endian::Little)
}

fn read_user_comment(
    tiff: &[u8],
    count: u32,
    val_bytes: &[u8],
    endian: Endian,
) -> Option<String> {
    let slice = resolve_data_slice(tiff, 1, count, val_bytes, endian)?;
    if slice.len() > 8 && slice.starts_with(b"UNICODE\0") {
        return decode_utf16_bytes(&slice[8..], endian);
    }
    let content = if slice.len() > 8 && slice.starts_with(b"ASCII\0\0\0") {
        &slice[8..]
    } else {
        slice
    };
    let s = String::from_utf8_lossy(content)
        .trim_matches('\0')
        .trim()
        .to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn read_rational_at(tiff: &[u8], offset: usize, endian: Endian, signed: bool) -> Option<f64> {
    let raw_num = read_u32(tiff, offset, endian)?;
    let raw_den = read_u32(tiff, offset.checked_add(4)?, endian)?;
    let (num, den) = if signed {
        (raw_num as i32 as f64, raw_den as i32 as f64)
    } else {
        (raw_num as f64, raw_den as f64)
    };
    if den == 0.0 || !num.is_finite() || !den.is_finite() {
        None
    } else {
        Some(num / den)
    }
}

fn read_single_rational(
    tiff: &[u8],
    typ: u16,
    count: u32,
    val_bytes: &[u8],
    endian: Endian,
) -> Option<f64> {
    if (typ != 5 && typ != 10) || count < 1 {
        return None;
    }
    let offset = read_u32(val_bytes, 0, endian)? as usize;
    read_rational_at(tiff, offset, endian, typ == 10)
}

fn read_rational_triplet(
    tiff: &[u8],
    typ: u16,
    count: u32,
    val_bytes: &[u8],
    endian: Endian,
) -> Option<[f64; 3]> {
    if (typ != 5 && typ != 10) || count < 3 {
        return None;
    }
    let signed = typ == 10;
    let offset = read_u32(val_bytes, 0, endian)? as usize;
    let d = read_rational_at(tiff, offset, endian, signed)?;
    let m = read_rational_at(tiff, offset.checked_add(8)?, endian, signed)?;
    let s = read_rational_at(tiff, offset.checked_add(16)?, endian, signed)?;
    Some([d, m, s])
}
