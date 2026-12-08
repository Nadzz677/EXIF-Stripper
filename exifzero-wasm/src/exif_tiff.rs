use crate::model::{GpsData, MetadataReport};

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
    date_stamp: Option<String>,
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

    parse_ifd(
        tiff,
        ifd0_offset,
        endian,
        source,
        report,
        &mut visited,
        |tag, typ, count, val_bytes, tiff_buf, rep| match tag {
            0x010E => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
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
                if let Some(orient) = read_short_value(typ, count, val_bytes, endian) {
                    if (1..=8).contains(&orient) {
                        rep.orientation = orient;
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
            0x8298 => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                    rep.add_tag("author", source, "Copyright", &s);
                }
            }
            0xC62F => {
                if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                    rep.set_serial_if_empty(&s);
                    rep.add_tag("serial", source, "CameraSerialNumber", &s);
                }
            }
            0x8769 => {
                if let Some(ptr) = read_long_value(typ, count, val_bytes, endian) {
                    exif_ifd_offset = Some(ptr as usize);
                }
            }
            0x8825 => {
                if let Some(ptr) = read_long_value(typ, count, val_bytes, endian) {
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
            source,
            report,
            &mut visited,
            |tag, typ, count, val_bytes, tiff_buf, rep| match tag {
                0x9003 => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        rep.date_time = Some(s.clone());
                        rep.add_tag("datetime", source, "DateTimeOriginal", &s);
                    }
                }
                0x9004 => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        rep.set_datetime_if_empty(&s);
                        rep.add_tag("datetime", source, "DateTimeDigitized", &s);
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
        let mut gps = GpsBuilder::default();
        parse_ifd(
            tiff,
            offset,
            endian,
            source,
            report,
            &mut visited,
            |tag, typ, count, val_bytes, tiff_buf, rep| match tag {
                0x0001 => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        gps.lat_ref = Some(s.to_ascii_uppercase());
                    }
                }
                0x0002 => {
                    if let Some(dms) = read_rational_triplet(tiff_buf, typ, count, val_bytes, endian)
                    {
                        gps.lat_dms = Some(dms);
                    }
                }
                0x0003 => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        gps.lon_ref = Some(s.to_ascii_uppercase());
                    }
                }
                0x0004 => {
                    if let Some(dms) = read_rational_triplet(tiff_buf, typ, count, val_bytes, endian)
                    {
                        gps.lon_dms = Some(dms);
                    }
                }
                0x0005 => {
                    if typ == 1 && count >= 1 {
                        gps.alt_ref = val_bytes.first().copied();
                    }
                }
                0x0006 => {
                    if let Some(alt) = read_single_rational(tiff_buf, typ, count, val_bytes, endian)
                    {
                        gps.alt = Some(alt);
                    }
                }
                0x001D => {
                    if let Some(s) = read_ascii(tiff_buf, typ, count, val_bytes, endian) {
                        gps.date_stamp = Some(s.clone());
                        rep.add_tag("gps", source, "GPSDateStamp", &s);
                    }
                }
                _ => {}
            },
        );

        if let (Some(lat_dms), Some(lon_dms)) = (gps.lat_dms, gps.lon_dms) {
            let mut lat = dms_to_decimal(lat_dms);
            let mut lon = dms_to_decimal(lon_dms);
            let lat_ref = gps.lat_ref.as_deref().unwrap_or("N");
            let lon_ref = gps.lon_ref.as_deref().unwrap_or("E");

            if lat_ref.starts_with('S') {
                lat = -lat.abs();
            }
            if lon_ref.starts_with('W') {
                lon = -lon.abs();
            }

            if lat.is_finite()
                && lon.is_finite()
                && (-90.0..=90.0).contains(&lat)
                && (-180.0..=180.0).contains(&lon)
            {
                let altitude = gps.alt.map(|a| {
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
}

fn parse_ifd<F>(
    tiff: &[u8],
    offset: usize,
    endian: Endian,
    _source: &str,
    report: &mut MetadataReport,
    visited: &mut Vec<usize>,
    mut on_entry: F,
) where
    F: FnMut(u16, u16, u32, &[u8], &[u8], &mut MetadataReport),
{
    if offset >= tiff.len() || visited.contains(&offset) || visited.len() >= 16 {
        return;
    }
    visited.push(offset);

    let Some(entry_count) = read_u16(tiff, offset, endian) else {
        return;
    };
    let entries_start = offset.saturating_add(2);
    let max_entries = (tiff.len().saturating_sub(entries_start)) / 12;
    let count_clamped = (entry_count as usize).min(max_entries).min(512);

    for i in 0..count_clamped {
        let entry_off = entries_start + i * 12;
        let Some(entry) = tiff.get(entry_off..entry_off + 12) else {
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
}

fn dms_to_decimal(dms: [f64; 3]) -> f64 {
    dms[0] + (dms[1] / 60.0) + (dms[2] / 3600.0)
}

fn read_u16(buf: &[u8], offset: usize, endian: Endian) -> Option<u16> {
    let slice = buf.get(offset..offset + 2)?;
    let arr: [u8; 2] = slice.try_into().ok()?;
    Some(match endian {
        Endian::Little => u16::from_le_bytes(arr),
        Endian::Big => u16::from_be_bytes(arr),
    })
}

fn read_u32(buf: &[u8], offset: usize, endian: Endian) -> Option<u32> {
    let slice = buf.get(offset..offset + 4)?;
    let arr: [u8; 4] = slice.try_into().ok()?;
    Some(match endian {
        Endian::Little => u32::from_le_bytes(arr),
        Endian::Big => u32::from_be_bytes(arr),
    })
}

fn read_short_value(typ: u16, count: u32, val_bytes: &[u8], endian: Endian) -> Option<u16> {
    if typ == 3 && count >= 1 {
        read_u16(val_bytes, 0, endian)
    } else {
        None
    }
}

fn read_long_value(typ: u16, count: u32, val_bytes: &[u8], endian: Endian) -> Option<u32> {
    if typ == 4 && count >= 1 {
        read_u32(val_bytes, 0, endian)
    } else {
        None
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
    if total_bytes == 0 || total_bytes > 65_536 {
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

fn read_user_comment(
    tiff: &[u8],
    count: u32,
    val_bytes: &[u8],
    endian: Endian,
) -> Option<String> {
    let slice = resolve_data_slice(tiff, 1, count, val_bytes, endian)?;
    let content = if slice.len() > 8
        && (slice.starts_with(b"ASCII\0\0\0") || slice.starts_with(b"UNICODE\0"))
    {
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

fn read_rational_at(tiff: &[u8], offset: usize, endian: Endian) -> Option<f64> {
    let num = read_u32(tiff, offset, endian)? as f64;
    let den = read_u32(tiff, offset + 4, endian)? as f64;
    if den == 0.0 {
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
    read_rational_at(tiff, offset, endian)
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
    let offset = read_u32(val_bytes, 0, endian)? as usize;
    let d = read_rational_at(tiff, offset, endian)?;
    let m = read_rational_at(tiff, offset + 8, endian)?;
    let s = read_rational_at(tiff, offset + 16, endian)?;
    Some([d, m, s])
}
