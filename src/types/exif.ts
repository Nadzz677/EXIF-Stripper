export type RiskLevel = 'high' | 'medium' | 'low' | 'clean';

export type ScrubMode = 'lossless' | 'deep';

export type OutputFormatOption = 'auto' | 'jpeg' | 'png' | 'webp';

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

export interface TechnicalInfo {
  width: number | null;
  height: number | null;
  bitDepth: number | null;
  colorType: string | null;
  encoding: string | null;
  dpi: string | null;
  colorSpace: string | null;
  hasAlpha: boolean | null;
  isAnimated: boolean | null;
}

export interface MetadataReport {
  format: 'jpeg' | 'png' | 'webp' | 'heic' | 'avif' | 'unknown';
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
  technical: TechnicalInfo;
  segmentsFound: string[];
  tags: ExtractedTag[];
}

export interface QueuedFile {
  id: string;
  originalFile: File;
  originalName: string;
  randomizedName: string;
  decodedSourceBlob: Blob | null;
  thumbnailUrl: string;
  status: QueueFileStatus;
  originalReport: MetadataReport;
  scrubbedBlob: Blob | null;
  scrubbedReport: MetadataReport | null;
  scrubbedSize: number;
  bytesSaved: number;
  sizeDelta: number;
  appliedMode: ScrubMode;
  autoOriented: boolean;
  reencodedForOrientation: boolean;
  originalSha256: string;
  scrubbedSha256: string;
  outputExt: string;
  expanded: boolean;
  rescanCount: number;
  lastRescannedAt: number | null;
  error: string | null;
}
