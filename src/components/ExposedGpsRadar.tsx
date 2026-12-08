import { Compass, MapPinOff, ShieldCheck } from 'lucide-react';
import type { QueuedFile } from '../types/exif';

interface ExposedGpsRadarProps {
  items: QueuedFile[];
  activeItem: QueuedFile | null;
  onSelect: (id: string) => void;
}

interface RadarPoint {
  id: string;
  name: string;
  x: number;
  y: number;
  latitude: number;
  longitude: number;
  isActive: boolean;
}

function projectToRadar(lat: number, lon: number): { x: number; y: number } {
  const normX = Math.max(-1, Math.min(1, lon / 180));
  const normY = Math.max(-1, Math.min(1, -lat / 90));
  const dist = Math.hypot(normX, normY);
  const scale = dist > 1 ? 1 / dist : 1;
  return {
    x: 120 + normX * scale * 84,
    y: 120 + normY * scale * 84,
  };
}

function clampToRadarCircle(x: number, y: number, maxRadius = 90): { x: number; y: number } {
  const dx = x - 120;
  const dy = y - 120;
  const dist = Math.hypot(dx, dy);
  if (dist <= maxRadius || dist === 0) {
    return { x, y };
  }
  const factor = maxRadius / dist;
  return {
    x: 120 + dx * factor,
    y: 120 + dy * factor,
  };
}

function buildRadarPoints(gpsItems: QueuedFile[], activeId: string | null): RadarPoint[] {
  if (gpsItems.length === 0) return [];

  const coords = gpsItems.map((item) => item.originalReport.gps!);
  const lats = coords.map((g) => g.latitude);
  const lons = coords.map((g) => g.longitude);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const latSpan = maxLat - minLat;
  const lonSpan = maxLon - minLon;
  const maxSpan = Math.max(latSpan, lonSpan);

  // When multiple photos cluster closely (< 5 deg apart), amplify local spread around their global anchor
  const rawPoints: RadarPoint[] = gpsItems.map((item, idx) => {
    const gps = coords[idx];
    const base = projectToRadar(gps.latitude, gps.longitude);
    let x = base.x;
    let y = base.y;

    if (gpsItems.length >= 2 && maxSpan > 0 && maxSpan < 5) {
      const midLat = (minLat + maxLat) / 2;
      const midLon = (minLon + maxLon) / 2;
      const anchor = projectToRadar(midLat, midLon);
      const normDx = lonSpan > 0 ? (gps.longitude - midLon) / (maxSpan / 2) : 0;
      const normDy = latSpan > 0 ? -(gps.latitude - midLat) / (maxSpan / 2) : 0;
      const spreadRadius = 36;
      const clamped = clampToRadarCircle(
        anchor.x + normDx * spreadRadius,
        anchor.y + normDy * spreadRadius,
        88,
      );
      x = clamped.x;
      y = clamped.y;
    }

    return {
      id: item.id,
      name: item.originalName,
      x,
      y,
      latitude: gps.latitude,
      longitude: gps.longitude,
      isActive: activeId === item.id,
    };
  });

  // Deterministic golden-angle de-overlapping so identical/burst GPS blips remain distinct & clickable
  const MIN_DIST = 13;
  const GOLDEN_ANGLE = 2.399963229728653;
  const placed: RadarPoint[] = [];

  for (const pt of rawPoints) {
    let candidate = { x: pt.x, y: pt.y };
    let step = 0;
    while (
      step < 32 &&
      placed.some((other) => Math.hypot(other.x - candidate.x, other.y - candidate.y) < MIN_DIST)
    ) {
      step += 1;
      const angle = step * GOLDEN_ANGLE;
      const radius = MIN_DIST * 0.85 * Math.sqrt(step);
      candidate = clampToRadarCircle(pt.x + Math.cos(angle) * radius, pt.y + Math.sin(angle) * radius, 90);
    }
    placed.push({ ...pt, x: candidate.x, y: candidate.y });
  }

  // Render active point last so it always sits on top
  return placed.sort((a, b) => Number(a.isActive) - Number(b.isActive));
}

export function ExposedGpsRadar({ items, activeItem, onSelect }: ExposedGpsRadarProps) {
  const gpsItems = items.filter((item) => item.originalReport.gps !== null);
  const points = buildRadarPoints(gpsItems, activeItem?.id ?? null);

  const activeGps = activeItem?.originalReport.gps ?? null;
  const activeScrubbedGps = activeItem?.scrubbedReport?.gps ?? null;

  return (
    <div className="rounded-xl border border-slate-800/90 bg-slate-950/65 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Compass className="h-4 w-4 text-[#EF4444]" />
          <h3 className="text-xs font-semibold tracking-wider text-slate-200 uppercase">
            Exposed GPS Radar (100% Offline)
          </h3>
          {gpsItems.length > 0 && (
            <span className="rounded bg-red-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-red-300">
              {gpsItems.length} Exposed
            </span>
          )}
        </div>
        <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
          Zero External Map Requests
        </span>
      </div>

      {/* Pure Offline SVG Radar */}
      <div className="mt-3 flex flex-col items-center">
        <svg
          viewBox="0 0 240 240"
          className="h-52 w-52 select-none"
          role="img"
          aria-label="Offline GPS Coordinate Radar"
        >
          <defs>
            <radialGradient id="radarBg" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#10B981" stopOpacity="0.09" />
              <stop offset="70%" stopColor="#0F172A" stopOpacity="0.65" />
              <stop offset="100%" stopColor="#090D16" stopOpacity="0.95" />
            </radialGradient>
            <linearGradient id="sweepGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#10B981" stopOpacity="0" />
              <stop offset="100%" stopColor="#10B981" stopOpacity="0.24" />
            </linearGradient>
          </defs>

          <circle cx="120" cy="120" r="106" fill="url(#radarBg)" stroke="#1E293B" strokeWidth="1.5" />
          <circle cx="120" cy="120" r="78" fill="none" stroke="#1E293B" strokeDasharray="3 3" strokeWidth="1" />
          <circle cx="120" cy="120" r="50" fill="none" stroke="#1E293B" strokeWidth="1" />
          <circle cx="120" cy="120" r="24" fill="none" stroke="#1E293B" strokeWidth="1" />

          {/* Crosshair axes */}
          <line x1="14" y1="120" x2="226" y2="120" stroke="#1E293B" strokeWidth="1" />
          <line x1="120" y1="14" x2="120" y2="226" stroke="#1E293B" strokeWidth="1" />

          {/* Cardinal labels */}
          <text x="120" y="25" textAnchor="middle" fill="#64748B" fontSize="9" fontFamily="JetBrains Mono, monospace">
            N
          </text>
          <text x="120" y="222" textAnchor="middle" fill="#64748B" fontSize="9" fontFamily="JetBrains Mono, monospace">
            S
          </text>
          <text x="24" y="123" textAnchor="middle" fill="#64748B" fontSize="9" fontFamily="JetBrains Mono, monospace">
            W
          </text>
          <text x="216" y="123" textAnchor="middle" fill="#64748B" fontSize="9" fontFamily="JetBrains Mono, monospace">
            E
          </text>

          {/* Subtle rotating sweep */}
          <g className="animate-radar-sweep">
            <path d="M 120 120 L 120 14 A 106 106 0 0 1 206 58 Z" fill="url(#sweepGrad)" />
          </g>

          {/* Center origin dot */}
          <circle cx="120" cy="120" r="2.5" fill="#10B981" opacity="0.7" />

          {/* Plotted GPS coordinate blips */}
          {points.map((pt) => (
            <g
              key={pt.id}
              role="button"
              tabIndex={0}
              aria-label={`Select ${pt.name} (${pt.latitude.toFixed(4)}, ${pt.longitude.toFixed(4)})`}
              className="cursor-pointer focus:outline-none"
              onClick={() => onSelect(pt.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelect(pt.id);
                }
              }}
            >
              <title>{`${pt.name}: ${pt.latitude.toFixed(4)}, ${pt.longitude.toFixed(4)}`}</title>
              {pt.isActive && (
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r="11"
                  fill="#EF4444"
                  fillOpacity="0.22"
                  stroke="#EF4444"
                  strokeWidth="1.2"
                />
              )}
              <circle
                cx={pt.x}
                cy={pt.y}
                r={pt.isActive ? '5' : '3.8'}
                fill={pt.isActive ? '#EF4444' : '#F59E0B'}
                stroke="#090D16"
                strokeWidth="1.5"
              />
            </g>
          ))}
        </svg>
      </div>

      {/* Active Coordinate Readout */}
      <div className="mt-3 rounded-lg border border-slate-800 bg-slate-900/75 p-3">
        {!activeItem ? (
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <MapPinOff className="h-4 w-4 shrink-0 text-slate-500" />
            <span>Add or select a photo to inspect its exposed GPS telemetry locally.</span>
          </div>
        ) : activeGps ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="truncate font-medium text-slate-300" title={activeItem.originalName}>
                {activeItem.originalName}
              </span>
              <span className="shrink-0 rounded bg-red-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-red-300">
                EXPOSED IN ORIGINAL
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1 font-mono text-xs">
              <div className="rounded bg-slate-950/80 px-2.5 py-1.5">
                <span className="block text-[10px] text-slate-500">LATITUDE</span>
                <span className="text-red-300">{activeGps.latitude.toFixed(6)}°</span>
              </div>
              <div className="rounded bg-slate-950/80 px-2.5 py-1.5">
                <span className="block text-[10px] text-slate-500">LONGITUDE</span>
                <span className="text-red-300">{activeGps.longitude.toFixed(6)}°</span>
              </div>
            </div>

            {activeGps.altitude !== null && (
              <div className="font-mono text-[11px] text-slate-400">
                Altitude: <span className="text-slate-200">{activeGps.altitude.toFixed(1)} m</span>
              </div>
            )}

            <div className="flex items-center gap-1.5 pt-1 font-mono text-[11px] text-[#10B981]">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span>
                {activeScrubbedGps
                  ? 'Warning: GPS still detected'
                  : 'Output Status: GPS Stripped (0 bytes)'}
              </span>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="truncate text-slate-300" title={activeItem.originalName}>
              {activeItem.originalName}
            </span>
            <span className="shrink-0 font-mono text-[11px] text-[#10B981]">
              No GPS Coordinates Found
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
