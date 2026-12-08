const MAX_ICC_DECOMPRESSED_BYTES: usize = 4 * 1024 * 1024;

pub enum PngIccpCheck {
    ValidClean,
    ValidNeedsRename { name: String, compressed: Vec<u8> },
    Invalid(&'static str),
}

pub fn validate_raw_icc(icc: &[u8]) -> Result<usize, &'static str> {
    if icc.len() < 132 {
        return Err("ICC profile too short");
    }
    if &icc[36..40] != b"acsp" {
        return Err("Missing acsp signature in ICC header");
    }
    let declared_size = u32::from_be_bytes([icc[0], icc[1], icc[2], icc[3]]) as usize;
    if declared_size < 132 || declared_size > icc.len() {
        return Err("Invalid declared ICC profile size");
    }
    Ok(declared_size)
}

pub fn crc32_png(chunk_type: &[u8; 4], payload: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in chunk_type.iter().chain(payload.iter()) {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

pub fn check_png_iccp(payload: &[u8]) -> PngIccpCheck {
    let Some(null_idx) = payload.iter().position(|&b| b == 0) else {
        return PngIccpCheck::Invalid("Missing iCCP profile name terminator");
    };
    if null_idx == 0 || null_idx > 79 {
        return PngIccpCheck::Invalid("Invalid iCCP profile name length");
    }
    let Some(&comp_method) = payload.get(null_idx + 1) else {
        return PngIccpCheck::Invalid("Truncated iCCP header");
    };
    if comp_method != 0 {
        return PngIccpCheck::Invalid("Unsupported iCCP compression method");
    }
    let zstream = &payload[null_idx + 2..];
    if zstream.is_empty() {
        return PngIccpCheck::Invalid("Empty iCCP compressed payload");
    }

    let Ok(decompressed) =
        miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(zstream, MAX_ICC_DECOMPRESSED_BYTES)
    else {
        return PngIccpCheck::Invalid("Corrupt or oversized iCCP zlib stream");
    };

    match validate_raw_icc(&decompressed) {
        Ok(declared_size) if declared_size == decompressed.len() => {}
        Ok(_) => return PngIccpCheck::Invalid("Covert trailing bytes inside iCCP zlib stream"),
        Err(reason) => return PngIccpCheck::Invalid(reason),
    }

    let profile_name = &payload[..null_idx];
    if profile_name == b"ICC" {
        PngIccpCheck::ValidClean
    } else {
        PngIccpCheck::ValidNeedsRename {
            name: String::from_utf8_lossy(profile_name).to_string(),
            compressed: zstream.to_vec(),
        }
    }
}
