use serde::Serialize;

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
    pub segments_found: Vec<String>,
    pub tags: Vec<ExtractedTag>,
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
            segments_found: Vec::new(),
            tags: Vec::new(),
        }
    }

    pub fn add_segment(&mut self, name: &str, byte_len: usize) {
        self.metadata_bytes = self.metadata_bytes.saturating_add(byte_len);
        if !self.segments_found.iter().any(|s| s == name) {
            self.segments_found.push(name.to_string());
        }
    }

    pub fn add_tag(&mut self, category: &str, source: &str, name: &str, value: &str) {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return;
        }
        let exists = self
            .tags
            .iter()
            .any(|t| t.source == source && t.name == name && t.value == trimmed);
        if !exists {
            self.tags.push(ExtractedTag {
                category: category.to_string(),
                source: source.to_string(),
                name: name.to_string(),
                value: truncate_display(trimmed, 180),
            });
        }
    }

    pub fn add_ai_tag(&mut self, label: &str) {
        let trimmed = label.trim();
        if !trimmed.is_empty() && !self.ai_tags.iter().any(|t| t == trimmed) {
            self.ai_tags.push(trimmed.to_string());
        }
    }

    pub fn set_make_if_empty(&mut self, val: &str) {
        let trimmed = val.trim();
        if self.camera_make.is_none() && !trimmed.is_empty() {
            self.camera_make = Some(trimmed.to_string());
        }
    }

    pub fn set_model_if_empty(&mut self, val: &str) {
        let trimmed = val.trim();
        if self.camera_model.is_none() && !trimmed.is_empty() {
            self.camera_model = Some(trimmed.to_string());
        }
    }

    pub fn set_lens_if_empty(&mut self, val: &str) {
        let trimmed = val.trim();
        if self.lens_model.is_none() && !trimmed.is_empty() {
            self.lens_model = Some(trimmed.to_string());
        }
    }

    pub fn set_serial_if_empty(&mut self, val: &str) {
        let trimmed = val.trim();
        if self.serial_number.is_none() && !trimmed.is_empty() {
            self.serial_number = Some(trimmed.to_string());
        }
    }

    pub fn set_datetime_if_empty(&mut self, val: &str) {
        let trimmed = val.trim();
        if self.date_time.is_none() && !trimmed.is_empty() {
            self.date_time = Some(trimmed.to_string());
        }
    }

    pub fn set_software_if_empty(&mut self, val: &str) {
        let trimmed = val.trim();
        if self.software.is_none() && !trimmed.is_empty() {
            self.software = Some(trimmed.to_string());
        }
    }

    pub fn finalize(&mut self) {
        self.total_tags = self.tags.len();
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

fn truncate_display(input: &str, max_chars: usize) -> String {
    let mut chars = input.chars();
    let collected: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{collected}...")
    } else {
        collected
    }
}
