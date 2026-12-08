export type RiskLevel = 'high' | 'medium' | 'low' | 'clean';

export type ScrubMode = 'lossless' | 'deep';

export type QueueFileStatus = 'processing' | 'clean' | 'error';

export interface ExtractedTag {
  category: string;
  source: string;
  name: string;
  value: string;
}

export interface GpsData {
  latitude: number;
  longitude: number;
  altitude: number | null;
  formatted: string;
}

export interface MetadataReport {
  format: 'jpeg' | 'png' | 'webp' | 'heic' | 'unknown';
  fileSize: number;
  totalTags: number;
  metadataBytes: number;
  riskLevel: RiskLevel;
  riskLabel: string;
  gps: GpsData | null;
  cameraMake: string | null;
  cameraModel: string | null;
  lensModel: string | null;
  serialNumber: string | null;
  hasMakerNote: boolean;
  dateTime: string | null;
  software: string | null;
  aiTags: string[];
  orientation: number;
  hasIccProfile: boolean;
  segmentsFound: string[];
  tags: ExtractedTag[];
}

export interface QueuedFile {
  id: string;
  originalFile: File;
  originalName: string;
  randomizedName: string;
  originalBytes: Uint8Array;
  thumbnailUrl: string;
  status: QueueFileStatus;
  originalReport: MetadataReport;
  scrubbedBlob: Blob | null;
  scrubbedBytes: Uint8Array | null;
  scrubbedReport: MetadataReport | null;
  scrubbedSize: number;
  bytesSaved: number;
  appliedMode: ScrubMode;
  autoOriented: boolean;
  outputExt: string;
  expanded: boolean;
  rescanCount: number;
  lastRescannedAt: number | null;
  error: string | null;
}
