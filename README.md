# ExifZero: 100% Client-Side EXIF & Metadata Stripper

[![Live App](https://img.shields.io/badge/Live_Demo-GitHub_Pages-10B981?style=for-the-badge&logo=github)](https://nadzz677.github.io/EXIF-Stripper/)
[![Rust + WASM](https://img.shields.io/badge/Engine-Rust_%2B_WebAssembly-F59E0B?style=for-the-badge&logo=rust)](exifzero-wasm/)
[![Zero Uploads](https://img.shields.io/badge/Network-Zero_Server_Uploads-10B981?style=for-the-badge)](#privacy--zero-knowledge-guarantees)
[![Offline PWA](https://img.shields.io/badge/PWA-Offline_Ready-38BDF8?style=for-the-badge)](#privacy--zero-knowledge-guarantees)

**ExifZero** is a zero-server-upload, browser-native photo metadata inspector and stripper powered by a compiled **Rust & WebAssembly** binary engine (`exifzero-wasm`) running inside a dedicated Web Worker.

**Live Website:** **[https://nadzz677.github.io/EXIF-Stripper/](https://nadzz677.github.io/EXIF-Stripper/)**

![ExifZero UI Preview](docs/preview.png)

---

## Privacy & Zero-Knowledge Guarantees

ExifZero is built for journalists, researchers, investigators, and privacy-conscious users who cannot trust third-party "upload-and-clean" websites:

- **100% In-Memory Processing:** Dropped photos (`JPG`, `PNG`, `WEBP`, `HEIC`) are read into volatile browser memory (`ArrayBuffer` / `Uint8Array`) and processed locally. **Zero bytes** ever leave your device.
- **No Database, No Storage, No Telemetry:** No cookies, no analytics, no `localStorage` photo caching, and no backend API. Object URLs for thumbnails and downloads exist only in your active tab and are revoked automatically.
- **Enforced by Content-Security-Policy:** Production builds ship with a strict `<meta>` CSP (`default-src 'none'`, `connect-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'`, `form-action 'none'`) and **self-hosted fonts** (`@fontsource/inter`, `@fontsource/jetbrains-mono`), making zero external network requests even on initial page load.
- **Offline PWA Support:** A build-hashed Service Worker caches the app shell, Web Worker, and `.wasm` engine so you can load the site, **turn off your Wi-Fi / enable Airplane Mode**, and continue scrubbing photos completely offline.
- **100% Offline GPS Radar:** Exposed coordinates are plotted on a pure SVG concentric radar (`Zero External Map Requests`), so it never loads external map tiles that could leak your photo's location to map providers.

### How to Independently Verify Zero Leaks
1. Open **DevTools (`F12`) → Network** (or disconnect Wi-Fi) before dropping photos to confirm **0 network requests** occur during inspection, scrubbing, or `.ZIP` export.
2. Click **`Re-Scan`** on any scrubbed card (or re-drop the downloaded file into ExifZero) to re-run the Rust/WASM parser against the output blob and confirm **`Verified Clean (0 Tags)`**.
3. Run `exiftool -G -a -s downloaded_clean.jpg` locally to verify `[EXIF]`, `[GPS]`, `[XMP]`, `[IPTC]`, and `[MakerNotes]` are completely absent.

---

## Key Features & Functions

| Feature | Description |
| :--- | :--- |
| **Lossless Binary Surgery (Rust/WASM)** | Parses and excises metadata segments directly at the byte level without re-encoding image pixels (`0%` quality loss). |
| **Deep Pixel Clean + Auto-Orientation** | Reads EXIF Orientation (`1 to 8`), applies the exact inverse HTML5 Canvas transform so portrait phone photos stay upright, redraws raw pixels onto a sterile canvas (wiping ICC profiles, non-standard markers, and C2PA data), and re-verifies the output through WASM. |
| **HEIC Support** | Inspects embedded EXIF/XMP inside `.heic`/`.heif` containers before converting locally (`createImageBitmap` / CSP-safe `heic2any`) into clean `.jpg` outputs without double-rotating `irot` portrait photos. |
| **Privacy X-Ray & Diff Drawer** | Side-by-side `ORIGINAL (BEFORE)` vs. `SCRUBBED (AFTER)` table showing GPS coordinates, camera make/model/serial, timestamps, software/AI tags, ICC status, stripped container names, and exact size delta. |
| **Risk Classification** | Flags `High Risk: GPS + Serial Exposed`, `Medium Risk: Device + Timestamp` / `Software / AI Tags`, and `Verified Clean (0 Tags)`. |
| **Exposed GPS Radar** | Interactive, keyboard-accessible offline SVG radar with adaptive clustering & golden-angle de-overlapping for burst/nearby photos. |
| **Filename Randomizer & Batch `.ZIP`** | Optional `clean_<hex>.ext` filename randomization and client-side `exifzero_clean_batch.zip` bundling via lazy-loaded `JSZip`. |

---

## Security Hardening Highlights

ExifZero uses **strict allowlist preservation** rather than fragile denylists:

- **JPEG (`exifzero-wasm/src/jpeg.rs`):** Strips `APP1` (EXIF/XMP/ExtXMP), `APP11` (JUMBF/C2PA), `APP13` (IPTC / Photoshop `8BIM`), `COM`, non-ICC `APP2` (`MPF`), and `APP3..APP15`; sanitizes `APP0` (`JFIF` thumbnails zeroed, `JFXX` stripped) and `APP14` (`Adobe` truncated to 12 bytes); validates multi-chunk `ICC_PROFILE\0` (`acsp` signature + exact size); and detects/truncates **Post-`EOI` trailers** (such as Google/Samsung Motion Photo MP4 videos with embedded GPS).
- **PNG (`exifzero-wasm/src/png.rs`):** Allowlists strictly validated structural, color, and APNG chunks (`IHDR`, `PLTE`, `IDAT`, `IEND`, `tRNS`, `gAMA`, `cHRM`, `sRGB`, `sBIT`, `cICP`, `mDCV`, `cLLI`, `pHYs`, `acTL`, `fcTL`, `fdAT`), strips `eXIf`, `tEXt`, `iTXt`, `zTXt`, `tIME`, `caBX`, private/ancillary chunks (`oFFs`, `vpAg`, `iDOT`, `dSIG`), non-empty covert `IEND` payloads, and Post-`IEND` trailers; decompresses `zTXt`/compressed `iTXt` (bounded via `miniz_oxide`) for accurate X-Ray; and anonymizes `iCCP` profile names to `ICC`.
- **WebP (`exifzero-wasm/src/webp.rs`):** Allowlists `VP8 `, `VP8L`, `ALPH`, `ANIM`, `VP8X`, validated `ICCP`, and `ANMF` (recursively allowlisting `ANMF` sub-chunks); strips `EXIF`, `XMP `, `XMP\0`, `LIST`, `C2PA`, `JUMB`, and Post-RIFF trailers; reconciles `VP8X` flags and recalculates RIFF size.
- **Memory & Filename Safety:** 32-bit `wasm32` checked integer arithmetic (`overflow-checks = true`), `256`-tag UI cap against quadratic DoS, Unicode Bidi override (`U+202E`) stripping, Zip Slip (`../`, `..\`) & Windows reserved-name sanitization, `100 MB` / `64 MP` canvas decompression-bomb limits, and **0 npm audit vulnerabilities**.

---

## Tech Stack

- **Core Engine:** Rust (`exifzero-wasm`) + `wasm-bindgen` + `serde-wasm-bindgen` + `miniz_oxide`
- **Frontend:** React 19, TypeScript, Vite 6, Tailwind CSS v4, Lucide Icons
- **Client-Side Libraries:** `heic2any` (lazy-loaded & CSP-patched), `jszip` (lazy-loaded), `@fontsource/inter`, `@fontsource/jetbrains-mono`
- **Deployment:** GitHub Actions → GitHub Pages ([deploy-pages.yml](.github/workflows/deploy-pages.yml))

---

## Local Development & Testing

```powershell
# 1. Install frontend dependencies
npm install

# 2. Run Rust unit tests (EXIF, XMP, JPEG, PNG, WebP, 32-bit safety)
cargo test --manifest-path exifzero-wasm/Cargo.toml

# 3. Compile Rust -> WebAssembly (requires rustup target wasm32-unknown-unknown + wasm-pack)
npm run build:wasm

# 4. Start local dev server
npm run dev

# 5. Build production bundle + run automated security & QA suite
npm run build
node scripts/generate-test-images.mjs
node scripts/verify-security-and-qa.mjs
```
