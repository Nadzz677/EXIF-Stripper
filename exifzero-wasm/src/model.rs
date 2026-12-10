use serde::Serialize;

pub const MAX_STORED_TAGS: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RiskLevel {
    High,
    Medium,
    Low,
    Clean,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedTag {
    pub category: String,
    pub source: String,
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpsData {
    pub latitude: f64,
    pub longitude: f64,
    pub altitude: Option<f64>,
    pub formatted: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TechnicalInfo {
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub bit_depth: Option<u8>,
    pub color_type: Option<String>,
    pub encoding: Option<String>,
    pub dpi: Option<String>,
    pub color_space: Option<String>,
    pub has_alpha: Option<bool>,
    pub is_animated: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataReport {
    pub format: String,
    pub file_size: usize,
    pub total_tags: usize,
    pub metadata_bytes: usize,
    pub risk_level: RiskLevel,
    pub risk_label: String,
    pub gps: Option<GpsData>,
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
    pub lens_model: Option<String>,
    pub serial_number: Option<String>,
    pub has_maker_note: bool,
    pub date_time: Option<String>,
    pub software: Option<String>,
    pub ai_tags: Vec<String>,
    pub orientation: u16,
    pub has_icc_profile: bool,
    pub technical: TechnicalInfo,
    pub segments_found: Vec<String>,
    pub tags: Vec<ExtractedTag>,
    #[serde(skip)]
    raw_tag_count: usize,
}

impl MetadataReport {
    pub fn new(format: &str, file_size: usize) -> Self {
        Self {
            format: format.to_string(),
            file_size,
            total_tags: 0,
            metadata_bytes: 0,
            risk_level: RiskLevel::Clean,
            risk_label: "Verified Clean (0 Tags)".to_string(),
            gps: None,
            camera_make: None,
            camera_model: None,
            lens_model: None,
            serial_number: None,
            has_maker_note: false,
            date_time: None,
            software: None,
            ai_tags: Vec::new(),
            orientation: 1,
            has_icc_profile: false,
            technical: TechnicalInfo::default(),
            segments_found: Vec::new(),
            tags: Vec::new(),
            raw_tag_count: 0,
        }
    }

    pub fn add_segment(&mut self, name: &str, byte_len: usize) {
        let clean_name = sanitize_text(name, 80);
        if clean_name.is_empty() {
            return;
        }
        self.metadata_bytes = self.metadata_bytes.saturating_add(byte_len);
        if self.segments_found.len() < 128 && !self.segments_found.iter().any(|s| s == &clean_name)
        {
            self.segments_found.push(clean_name);
        }
    }

    pub fn add_tag(&mut self, category: &str, source: &str, name: &str, value: &str) {
        let clean_name = sanitize_text(name, 80);
        let clean_val = sanitize_text(value, 180);
        if clean_name.is_empty() || clean_val.is_empty() {
            return;
        }
        let clean_source = sanitize_text(source, 48);

        if self.tags.len() >= MAX_STORED_TAGS {
            self.raw_tag_count = self.raw_tag_count.saturating_add(1);
            return;
        }

        let exists = self
            .tags
            .iter()
            .any(|t| t.source == clean_source && t.name == clean_name && t.value == clean_val);
        if !exists {
            self.tags.push(ExtractedTag {
                category: category.to_string(),
                source: clean_source,
                name: clean_name,
                value: clean_val,
            });
            self.raw_tag_count = self.raw_tag_count.saturating_add(1);
        }
    }

    pub fn add_ai_tag(&mut self, label: &str) {
        let clean = sanitize_text(label, 80);
        if !clean.is_empty()
            && self.ai_tags.len() < 32
            && !self.ai_tags.iter().any(|t| t == &clean)
        {
            self.ai_tags.push(clean);
        }
    }

    pub fn set_make_if_empty(&mut self, val: &str) {
        let clean = sanitize_text(val, 180);
        if self.camera_make.is_none() && !clean.is_empty() {
            self.camera_make = Some(clean);
        }
    }

    pub fn set_model_if_empty(&mut self, val: &str) {
        let clean = sanitize_text(val, 180);
        if self.camera_model.is_none() && !clean.is_empty() {
            self.camera_model = Some(clean);
        }
    }

    pub fn set_lens_if_empty(&mut self, val: &str) {
        let clean = sanitize_text(val, 180);
        if self.lens_model.is_none() && !clean.is_empty() {
            self.lens_model = Some(clean);
        }
    }

    pub fn set_serial_if_empty(&mut self, val: &str) {
        let clean = sanitize_text(val, 180);
        if self.serial_number.is_none() && !clean.is_empty() {
            self.serial_number = Some(clean);
        }
    }

    pub fn set_datetime_if_empty(&mut self, val: &str) {
        let clean = sanitize_text(val, 180);
        if self.date_time.is_none() && !clean.is_empty() {
            self.date_time = Some(clean);
        }
    }

    pub fn set_software_if_empty(&mut self, val: &str) {
        let clean = sanitize_text(val, 180);
        if self.software.is_none() && !clean.is_empty() {
            self.software = Some(clean);
        }
    }

    pub fn finalize(&mut self) {
        if self.has_icc_profile && self.technical.color_space.is_none() {
            self.technical.color_space = Some("Embedded ICC".to_string());
        }
        self.total_tags = self.raw_tag_count.max(self.tags.len());
        let has_device = self.camera_make.is_some()
            || self.camera_model.is_some()
            || self.lens_model.is_some()
            || self.has_maker_note;

        if self.total_tags == 0 && self.segments_found.is_empty() {
            self.risk_level = RiskLevel::Clean;
            self.risk_label = "Verified Clean (0 Tags)".to_string();
        } else if self.gps.is_some() && self.serial_number.is_some() {
            self.risk_level = RiskLevel::High;
            self.risk_label = "High Risk: GPS + Serial Exposed".to_string();
        } else if self.gps.is_some() {
            self.risk_level = RiskLevel::High;
            self.risk_label = "High Risk: GPS Location Exposed".to_string();
        } else if self.serial_number.is_some() {
            self.risk_level = RiskLevel::High;
            self.risk_label = "High Risk: Device Serial Exposed".to_string();
        } else if has_device && self.date_time.is_some() {
            self.risk_level = RiskLevel::Medium;
            self.risk_label = "Medium Risk: Device + Timestamp".to_string();
        } else if !self.ai_tags.is_empty() || self.software.is_some() {
            self.risk_level = RiskLevel::Medium;
            self.risk_label = "Medium Risk: Software / AI Tags".to_string();
        } else if has_device || self.date_time.is_some() {
            self.risk_level = RiskLevel::Medium;
            self.risk_label = "Medium Risk: Camera / Timestamp".to_string();
        } else {
            self.risk_level = RiskLevel::Low;
            self.risk_label = "Low Risk: Metadata Present".to_string();
        }
    }
}

fn is_bidi_override(c: char) -> bool {
    matches!(
        c,
        '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'
    )
}

pub fn sanitize_text(input: &str, max_chars: usize) -> String {
    let mut cleaned = String::with_capacity(input.len().min(max_chars.saturating_mul(4)));
    let mut prev_space = false;
    let mut char_count = 0usize;
    let mut truncated = false;

    for ch in input.chars() {
        if is_bidi_override(ch) {
            continue;
        }
        let mapped = if ch.is_control() {
            if matches!(ch, '\t' | '\n' | '\r') {
                ' '
            } else {
                continue;
            }
        } else if ch.is_whitespace() {
            ' '
        } else {
            ch
        };

        if mapped == ' ' {
            if cleaned.is_empty() || prev_space {
                continue;
            }
            prev_space = true;
        } else {
            prev_space = false;
        }

        if char_count >= max_chars {
            truncated = true;
            break;
        }
        cleaned.push(mapped);
        char_count += 1;
    }

    while cleaned.ends_with(' ') {
        cleaned.pop();
    }

    if truncated && !cleaned.is_empty() {
        cleaned.push_str("...");
    }

    cleaned
}
