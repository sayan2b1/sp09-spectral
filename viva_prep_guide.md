# SP09 Spectral Leakage Analyzer — Complete Viva Preparation Guide

> **Codebase Snapshot:** `sp09-spectral` at commit `bfb1d9b`  
> **Live URLs:** [GitHub Pages](https://sayan2b1.github.io/sp09-spectral/) · [Vercel Mirror](https://sp09-spectral.vercel.app)  
> **Tech Stack:** React 18 · Vite 5 · Recharts 2 (SVG) · Pure JS DSP Engine (zero external math libraries) · Web Audio API · GitHub Actions + Vercel

---

## 1. Architecture & Data Flow (Memorize This First)

If the instructor says *"Walk me through how your code works from slider move or CSV import to graph update"*, trace this exact pipeline:

```mermaid
flowchart TD
    A["User Input (Slider, Preset, Mic, WAV/MP3, CSV/TSV/TXT)"] --> B["Upload Decoder (UTF-8 / UTF-16 BOM) + parseSignalCSV()"]
    B --> C["React State in App.jsx (csvChannels, fs, removeDc)"]
    A --> C
    C --> D["Sample Count N = clamp(round(fs * T), 16, 16384)"]
    D --> E["useMemo DSP Pipeline"]
    E --> F["generateSignal() + optional AC-coupling (subtract mean)"]
    F --> G["computeSpectrum(x, CH1/CH2/6x, fs, effectiveZeroPad)"]
    F --> H["Benchmark Loop (6 windows, adaptive benchPad)"]
    G --> I["generateWindow() + Coherent Gain (cg)"]
    I --> J["Zero-pad to nFFT = N * zeroPadFactor"]
    J --> K["bluesteinFFT() -> Exact DFT (uses fftRadix2)"]
    K --> L["Single-sided scaling -> Linear & dB + Leaked Power %"]
    H --> M["quantifyWindowMetrics(wType, N, fs, magDb, 4096 -> dynamic p2)"]
    L --> N["Decimated Arrays (timeData <=512, peak-preserving spectrumData <=1024)"]
    M --> O["MetricsTable & SP09 CSV Export"]
    N --> P["TimeDomainChart & SpectrumChart (auto-scaling Y-axes, Recharts SVG)"]
    L --> Q["TelemetryBar (5 live readouts)"]
```

### File-by-File Map (One-Line Pitch per File)

| File | Role in the Project |
| :--- | :--- |
| [src/main.jsx](src/main.jsx) | **App Entry + Resilience.** Mounts React inside a class-based `ErrorBoundary` so unexpected runtime errors render a recovery screen instead of a blank page. |
| [src/dspEngine.js](src/dspEngine.js) | **The Brain.** Pure JS DSP math: window generation, signal synthesis, Cooley-Tukey Radix-2 FFT, multi-column CSV parser (`parseSignalCSV`), Bluestein arbitrary-$N$ FFT, coherent-gain spectrum, and window/peak quantification. |
| [src/App.jsx](src/App.jsx) | **The Controller.** Holds all React state, handles Live Mic (`Web Audio API`), BOM-aware CSV/TSV/TXT & audio uploads, channel switching, AC-coupling (`removeDc`), presets, `useMemo` DSP execution, CSV export (`SP09_...csv`), theme & responsive drawer state. |
| [TopBar.jsx](src/components/TopBar.jsx) | Controls drawer toggle, Dark/Light theme button, **`SP09`** badge, 4 preset buttons, Live Mic toggle, Export CSV button. |
| [TelemetryBar.jsx](src/components/TelemetryBar.jsx) | 5-cell live readout strip: `SAMPLES / FFT`, `CYCLES (k = f0·T)`, `BIN ALIGNMENT`, `CH1 PSLL`, `LEAKED POWER` (all with hover `title` hints). |
| [InstrumentRack.jsx](src/components/InstrumentRack.jsx) | Left sidebar with 3 panel sections: Input Signal Source (including `CSV Signal Channel`, `Remove DC Offset`, `10000`/`50000`/`100000 Hz` & dynamic detected `fs` options, inline import errors), Window & Capture Duration (`CH1 vs CH2` or `All Windows (6x)`), and FFT Display & DTFT Scaling. |
| [TimeDomainChart.jsx](src/components/TimeDomainChart.jsx) | Trace A Recharts SVG line chart plotting `Raw Input`, `Window Envelope`, and `Windowed Signal` vs time (`s`). Keeps `[-1.2, 1.2]` for standard signals and auto-scales when `maxAbs > 1.2`. |
| [SpectrumChart.jsx](src/components/SpectrumChart.jsx) | Trace B Recharts SVG chart plotting single-sided magnitude (`dB` or `linear`) up to Nyquist (`fs / 2`), auto-scaling upper bounds when peaks exceed `6 dB` or `1.1` linear. Dark mode colors CH2 Rectangular amber `#fbbf24` dashed for contrast. |
| [MetricsTable.jsx](src/components/MetricsTable.jsx) | Benchmark table showing Theoretical PSLL, `-3 dB` width, Null-to-Null width, Measured PSL badge, Leaked Power (%) badge, and Detected Peak (`Hz`). |
| [StatusBar.jsx](src/components/StatusBar.jsx) | Bottom status strip displaying live/synthetic state, bin spacing `fs/N`, `8192` label, and course tag. |
| [src/index.css](src/index.css) | CSS custom properties (`[data-theme="dark"]` / `[data-theme="light"]`), flexbox workbench layout, responsive off-canvas drawer below `1024px` or portrait orientation. |
| [vite.config.js](vite.config.js) | Sets `base: './'` so built asset paths work on both root (`/`) on Vercel and subpath (`/sp09-spectral/`) on GitHub Pages. |
| [deploy.yml](.github/workflows/deploy.yml) | Two-stage GitHub Pages pipeline (`build` -> `deploy` with `needs: build`) plus a 5-second retry if artifact metadata lags. |

---

## 2. Deep Dive: `src/dspEngine.js` (Line-by-Line)

Everything uses **`Float64Array`** for DSP buffers — IEEE-754 double precision (`~15–17` decimal digits), contiguous memory, and minimal garbage collection churn during FFT loops.

### A. `WINDOW_SPECS` (Lines 31–38)
Lookup table storing theoretical PSLL, **half** main-lobe width in bins (`mainLobeBins`, i.e., center to first null), and trace hex color:

| Window | Formula Used in Code | `psll` | `mainLobeBins` (1-sided) | Null-to-Null (Theory) |
| :--- | :--- | :---: | :---: | :---: |
| Rectangular | $w[n] = 1$ | `-13.3 dB` | `1` | `2 bins` |
| Bartlett | $1 - \left\|\frac{2n - (N-1)}{N-1}\right\|$ | `-26.5 dB` | `2` | `4 bins` |
| Hann | $0.5(1 - \cos p)$ | `-31.5 dB` | `2` | `4 bins` |
| Hamming | $0.54 - 0.46\cos p$ | `-42.7 dB` | `2` | `4 bins` |
| Blackman | $0.42 - 0.5\cos p + 0.08\cos 2p$ | `-58.1 dB` | `3` | `6 bins` |
| Flat-Top | 5-term ISO cosine sum (HFT/SFT-style) | `-93.0 dB` | `5` | `10–12 bins` |

### B. `generateWindow(wType, N)` (Lines 49–90)
- Handles edge cases `N <= 0` (empty array) and `N === 1` (`[1.0]`).
- Uses `p = (2 * Math.PI * n) / N` (line 65, **DFT-periodic / asymmetric form**) for `Hann`, `Hamming`, `Blackman`, and `Flat-Top`.
  - **Why divide by `N` instead of `N - 1`?** In DFT spectral analysis, dividing by `N` makes the window periodic with period `N`, meaning `w[N]` would equal `w[0]`, preserving exact orthogonality across DFT bins (matching `scipy.signal.windows.hann(N, sym=False)` or MATLAB's `'periodic'` flag).
- Note: `Bartlett` (line 84) uses `N - 1` (symmetric form, so both endpoints `n = 0` and `n = N - 1` equal `0`).

### C. `generateSignal(type, N, fs, f0, f2 = 250, amp2 = 0.025, customSamples = null)` (Lines 97–141)
- **`custom`**: wraps/tiles `customSamples[n % len]` to fill `N` samples.
- **`sine`**: $\sin(2\pi f_0 t_n)$ where $t_n = n / f_s$.
- **`two_tone` / `dualsine`**: $\sin(2\pi f_0 t_n) + a_2 \sin(2\pi f_2 t_n)$. Called from [src/App.jsx#L282](src/App.jsx#L282) with `f2 = 250`, `amp2 = 0.025`. Since $20\log_{10}(0.025) = -32.04\text{ dB}$, the weak tone is at **`-32 dB` at `250 Hz`**. (If `f2` were falsy/0, it falls back to `f0 + 18.0`.)
- **`square`**: hard threshold `sin(...) >= 0 ? 1 : -1` (ideal square wave containing odd harmonics $f_0, 3f_0, 5f_0, \dots$ — harmonics above Nyquist alias).
- **`multi_tone`**: $f_0$ (`1.0`), $1.5 f_0$ (`0.4`), $2.2 f_0$ (`0.15`).
- **`chirp`**: Linear FM sweep from `fStart = 20 Hz` to `fEnd = max(70, fs/2 - 20)`. Instantaneous frequency is $f(t) = f_{\text{start}} + 2 k t$ where `chirpRate` $k = \frac{f_{\text{end}} - f_{\text{start}}}{2T}$, so integrating gives phase $2\pi(f_{\text{start}} t + k t^2)$.

### D. `fftRadix2(re, im, inverse = false)` (Lines 147–191)
- **Iterative, in-place Cooley-Tukey Decimation-In-Time (DIT) FFT**, complexity $O(n \log n)$ for power-of-2 lengths.
- **Step 1 — Bit-reversal permutation:** Reorders indices in-place using bitwise carry propagation so butterfly stages work on contiguous pairs without recursion overhead.
- **Step 2 — Butterfly stages:** Loops `len = 2, 4, 8, ..., n` (`half = len >> 1`). Computes twiddle factor step `wLen = exp(±j 2π / len)`. For each pair `(u, v)`:
  - `u' = u + w·v`
  - `v' = u - w·v`
  - Multiplies `w *= wLen` incrementally to avoid calling `Math.cos`/`Math.sin` inside the inner loop.
- **Step 3 — Inverse scaling:** When `inverse = true`, `sign` flips from `-1` to `+1` and every output element is divided by `n`.

### E. `parseSignalCSV(text)` (Lines 200–323)
Added to cleanly parse real hardware exports (such as **PixelPulse2 / ADALM1000** CSV files) alongside single-column numeric files:
- **Strips UTF-8 BOM (`\uFEFF`)**, trims blank lines, ignores `#` comment lines.
- **Auto-detects delimiter:** `,` → `\t` → `;` → whitespace.
- **Strict numeric detection (`STRICT_NUMBER_RE`, line 200):** `/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/` — ensures headers like `0A_Voltage` are recognized as headers rather than parsed as `0` by `parseFloat("0A_Voltage")`!
- **Timestamp column detection:** Matches headers `/^(?:time|timestamp|t)(?:\s*\(.*\))?$/i` with monotonically increasing samples, estimates `detectedFs = round((len - 1) / span)`, and excludes timestamps from selectable signal channels.
- **PixelPulse2 detection (line 297):** Detects headers matching `/^\d+[AB]_(Voltage|Current)$/i` (`0A_Voltage`, `0A_Current`, `0B_Voltage`, `0B_Current`); when no timestamp column is present, defaults `detectedFs` to `100000` Hz (ADALM1000's standard rate — still editable in the sidebar dropdown).
- **Default channel heuristic (lines 303–319):** Scores each channel by amplitude range (with a `100×` bonus for headers matching `/voltage|volt/i`) so `0A_Voltage` is selected over an open-circuit current noise channel.
- **Single-column compatibility:** Files like [sample_signal.csv](sample_signal.csv) return a single `{ name: 'Signal', samples }` channel.

### F. `bluesteinFFT(inputReal)` (Lines 329–389)
- Guards `n <= 0` (line 331) by returning empty `Float64Array(0)` pairs.
- Standard Radix-2 FFT only works when $N = 2^m$. Captures like `N = 210`, `150`, or `10000` are non-powers of 2; secretly zero-padding `210` to `256` would alter bin spacing from `4.76 Hz` to `3.91 Hz` and break exact coherent-lock demonstrations.
- **Power-of-2 shortcut (lines 337–340):** `(n & (n - 1)) === 0` checks powers of 2 in $O(1)$ bitwise arithmetic and runs `fftRadix2` directly.
- **Chirp-Z Identity:** Rewrite $nk = \frac{n^2 + k^2 - (k - n)^2}{2}$:
  $$X[k] = e^{-j\frac{\pi k^2}{N}} \sum_{n=0}^{N-1} \left( x[n]\, e^{-j\frac{\pi n^2}{N}} \right) e^{+j\frac{\pi (k - n)^2}{N}}$$
- **Modulo trick (line 349):** `const angle = (Math.PI * ((i * i) % (2 * n))) / n;` — because $e^{\pm j \pi m / n}$ has period $2n$ in $m$, reducing `i² mod 2n` prevents floating-point precision loss for large indices.
- **Linear Convolution via Circular FFT:**
  1. Choose smallest power of 2 $m \ge 2n - 1$ (prevents wrap-around aliasing).
  2. Fill `a[i] = x[i] · e^{-jθ_i}` for $0 \le i < n$ (zeros elsewhere).
  3. Fill `b[0] = 1`, symmetrically `b[i] = b[m - i] = e^{+jθ_i}` for $1 \le i < n$.
  4. Compute `IFFT(FFT(a) · FFT(b))` via `fftRadix2` and post-multiply by `e^{-jθ_i}`.
- **Complexity:** $O(m \log m) = O(N \log N)$ time (since $m < 4N$), $O(N)$ space.

### G. `computeSpectrum(x, windowType, fs, zeroPadFactor = 1)` (Lines 395–456)
1. **Window multiplication & Coherent Gain (`cg /= N`, line 405):**
   $$y[n] = x[n] \cdot w[n], \qquad CG = \frac{1}{N}\sum_{n=0}^{N-1} w[n]$$
2. **Zero-padding (line 407):** `nFFT = N * zeroPadFactor`. Trailing zeros are appended *after* windowing.
3. **Single-sided FFT & normalization:**
   - `numBins = floor(nFFT / 2) + 1` (line 412, covering `0 Hz` to `fs / 2`).
   - DC (`k = 0`) and Nyquist (`k = numBins - 1` when `nFFT` is even) divide by `N * cg`.
   - Interior bins divide by `(N * cg) / 2` so a unit sine wave peaks at `1.0` linear (`0 dB`).
   - Clamping `Math.max(lin, 1e-6)` prevents `log10(0) = -Infinity`, flooring dB at **`-120 dB`**.
4. **Leaked Power Ratio % (line 444):**
   - Sums `magLinear[k]²` across all single-sided bins → `totalPower`, and inside `[peakIdx - halfLobe, peakIdx + halfLobe]` (`halfLobe = mainLobeBins * zeroPadFactor`) → `mainPower`.
   - `leakedPowerRatio = max(0, (1 - mainPower / totalPower) * 100)`.

### H. `quantifyWindowMetrics(wType, N, fs, magDB, N_interp = 8192)` (Lines 461–587)
Computes two **separate** metric groups:
1. **Window Kernel Metrics** (from the FFT of the pure window `w`):
   - **Dynamic power-of-2 sizing (lines 465–467):** `targetInterp = Math.max(2, N_interp, Math.min(65536, N * 4), N)`, rounded up to the next power of 2 `interpSize`. This both prevents `RangeError` in `real.set(w)` when `N > 4096` and preserves at least `4×` oversampling (capped at `65536`) so sidelobe peaks stay accurate on `10,000`-sample captures!
   - **`-3 dB` Main-Lobe Width (lines 485–493):** Finds first crossing of `-3.0103 dB` ($20\log_{10}(1/\sqrt{2})$), linearly interpolates `k3dB`, and doubles it (`2 * k3dB * fs / interpSize`).
   - **Null-to-Null Width (lines 495–509):** Searches `winDB` in `[0.70 * m, 1.45 * m]` (where `m = mainLobeBins * (interpSize / N)`) for the minimum `kNull`, then doubles it.
   - **Measured PSL (lines 511–517):** Starts at `kNull + 3` and finds the maximum `winDB[k]` up to `halfInterp`.
2. **Signal Peak Detection** (from the signal's `magDB` array):
   - **Normal windows (lines 558–575):** 3-point parabolic interpolation around `peakIdx` with `α = magDB[k-1]`, `β = magDB[k]`, `γ = magDB[k+1]`:
     $$\delta = \frac{1}{2} \cdot \frac{\alpha - \gamma}{\alpha - 2\beta + \gamma}, \qquad f_{\text{peak}} = (k + \delta) \cdot \frac{f_s}{n_{\text{FFT}}}$$
     - Coherent snap guard: if `|δ| < 0.08` and `|rawFreq - nearestCoherent| < 1e-3`, snaps to `nearestCoherent` to ignore tiny negative-frequency leakage pull.
   - **`Flat-Top` special case (lines 537–556):** Collects all bins within **`0.5 dB`** of `maxVal` (within `±20` bins of `peakIdx`, capped at `magDB.length / 4`) and takes the symmetric midpoint `(crest[0] + crest[crest.length - 1]) / 2.0`, snapping to `nearestCoherent` when aligned.

---

## 3. Deep Dive: `src/App.jsx`, Error Safety & Web Platform Features

- **Bounded Sample Count & `fs` Locking ([src/App.jsx#L260-L276](src/App.jsx#L260-L276)):**
  - `N = Math.min(16384, Math.max(16, Math.round(fs * duration)))` — caps `N` at `16384` so browser memory can never blow up.
  - When `signalType === 'custom'`, changing `Sampling Rate (fₛ)` updates `duration = customSamples.length / val` so `N` stays locked to the imported capture length (instead of multiplying `N` by 100 when selecting `100000 Hz`).
  - `isCoherent = Math.abs(cycles - Math.round(cycles)) < 1e-4` using `actualT = N / fs` (not raw slider `duration`).
- **AC-Coupling / DC Removal ([src/App.jsx#L282-L289](src/App.jsx#L282-L289)):**
  - Defaults `removeDc = true` on file uploads. Subtracts the sample mean from `rawX` so unipolar hardware captures (e.g., ADALM1000 `0–2.5 V` centered at `1.25 V`) don't clip or lock peak detection onto `0 Hz`.
- **Performance Optimization (`useMemo`, [src/App.jsx#L281-L381](src/App.jsx#L281-L381)):**
  - `theme` and `isSidebarOpen` are excluded from dependencies so UI toggles never re-run FFTs.
  - **Adaptive padding for large captures:**
    - `effectiveZeroPad = Math.max(1, Math.min(zeroPadFactor, Math.floor(32768 / N)))` (line 293)
    - `benchPad = N > 4096 ? 1 : (N > 1024 ? 2 : 4)` (line 365)
    - Presets (`N = 150, 200, 210`) remain untouched at exact `zeroPadFactor` and `benchPad = 4`.
  - **Plot decimation:** `timeData` strides down to `<= 512` points (line 313). `spectrumData` uses **peak-preserving bucket decimation** (lines 328–341): inside each bucket of `freqStep` bins, it picks the bin with the highest `CH1` linear magnitude so sharp low-frequency peaks (like bin `9` / `90 Hz` in `pp2-data.csv`) are **never skipped**.
  - All Recharts `<Line>` elements set `isAnimationActive={false}` to prevent lag while dragging sliders.
- **File Upload Pipeline (`handleFileUpload`, [src/App.jsx#L132-L199](src/App.jsx#L132-L199)):**
  - Case-insensitive extension check supporting `.csv`, `.tsv`, `.txt`, and audio formats (`.wav`, `.mp3`, etc.).
  - **BOM-aware decoding:** Reads `ArrayBuffer`, inspects the first 2 bytes (`0xFF 0xFE` → `utf-16le`, `0xFE 0xFF` → `utf-16be`, else `utf-8`) and decodes with `TextDecoder` — needed because files like [sample_signal.csv](sample_signal.csv) are UTF-16LE encoded.
  - Multi-column CSVs populate `csvChannels` (capped at `16384` samples per channel) and trigger the `CSV Signal Channel` dropdown via `handleSelectChannel` (lines 203–210).
  - Audio uploads decode via `AudioContext.decodeAudioData`, extract up to `1024` mono samples starting at `min(1000, floor(length / 4))`, adopt `audioCtx.sampleRate`, and close the `AudioContext` in `finally`.
  - Wrapped in `try/catch` with inline `importError` display, and resets `e.target.value = ''` so the same file can be re-uploaded.
- **Live Microphone Stream (`toggleMicrophone`, [src/App.jsx#L92-L123](src/App.jsx#L92-L123)):**
  - Uses `navigator.mediaDevices.getUserMedia({ audio: true })` → `AnalyserNode` (`fftSize = 512`) → polls `getFloatTimeDomainData` every `80 ms` (`~12.5 Hz`).
- **Presets (`applyPreset`, [src/App.jsx#L213-L255](src/App.jsx#L213-L255)):**
  - Presets load the 4 classic synthetic experiments (`50 Hz`, `1000 Hz`, `N = 200 / 210 / 150`). Manual setters clear `activePreset` so the pulsing badge unlatches immediately on customization. When inspecting an uploaded CSV, switch windows via `CH1 Primary Window` / `All Windows (6x)` in the sidebar.
- **CSV Export (`exportMetricsCSV`, [src/App.jsx#L384-L395](src/App.jsx#L384-L395)):**
  - Builds CSV text in memory, wraps in a `Blob`, and downloads `SP09_Spectral_Leakage_N${N}_T${duration.toFixed(3)}s.csv`.
- **Resilience (`ErrorBoundary`, [src/main.jsx](src/main.jsx)):**
  - Catches rendering/DSP exceptions and shows the error message plus a `Reload Workbench` button instead of a blank screen.
- **Dynamic Y-Axis Scaling:**
  - [TimeDomainChart.jsx](src/components/TimeDomainChart.jsx): keeps `[-1.2, 1.2]` with fixed ticks for standard signals; auto-scales to `±1.15 × maxAbs` when values exceed `1.2`.
  - [SpectrumChart.jsx](src/components/SpectrumChart.jsx): scans all plotted series keys; expands `dB` upper bound past `6 dB` or `linear` upper bound past `1.1` when needed.
- **Theming & Responsive Layout:**
  - `theme` persists in `localStorage` under `'sp09_theme'` and syncs to `<html data-theme="...">` + `<meta name="theme-color">`.
  - On touch devices, portrait screens, or width `< 1024px`, `isSidebarOpen` defaults to `false` (off-canvas slide drawer with backdrop).

---

## 4. Exact Verified Numbers (Presets + Real Hardware CSV)

Exact outputs from running `src/dspEngine.js`:

### Synthetic Reference Presets

| Preset | Params (`f0, fs, T, N, k`) | CH1 / CH2 | `zeroPad` (`nFFT`) | Telemetry Leak | Table Leak (Rect / Hann / Blackman) | Key Observation |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| **Coherent Lock** | `50 Hz, 1000 Hz, 0.20 s, N=200, k=10.000` | Rect / Off | `1x` (`200`) | **`0.00%`** | `9.63%` / `0.05%` / `0.00%` | Every bin except bin `10` hits an exact Dirichlet null (`0%` leak). All 6 peaks read **`50 Hz`**. |
| **Half-Bin Leakage** | `50 Hz, 1000 Hz, 0.21 s, N=210, k=10.500` | Hann / Rect | `1x` (`210`) | **`0.05%`** | `9.62%` / `0.05%` / `0.00%` | Worst-case straddle. Rect leaks across the whole spectrum; Hann suppresses distant sidelobes sharply. Note Blackman shows `38.09 Hz (8 bins)`, `-59.4 dB` (see Section 5 #2). |
| **Two-Tone Masking** | `50 Hz + 250 Hz (-32 dB), N=210, k=10.500` | Blackman / Rect | `2x` (`420`) | **`0.06%`** | `9.67%` / `0.11%` / `0.06%` | Weak tone adds `+0.06%` power ($0.025^2/(1+0.025^2)=0.0625\%$). Blackman reveals the `250 Hz` peak cleanly; Rect's sidelobes drown it out. |
| **8x Zero-Pad** | `50 Hz, 1000 Hz, 0.15 s, N=150, k=7.500` | Rect / Hann | `8x` (`1200`) | **`9.56%`** | `9.53%` / `0.05%` / `0.00%` | Smoothly traces continuous DTFT lobes & nulls; proves zero-padding interpolates display without narrowing physical main lobe. |

### Real Hardware Capture: PixelPulse2 `pp2-data.csv` (`10,000 pts × 4 ch @ 100 kHz`, `0A_Voltage`, AC-coupled, `67.6 ms` total)

| Window | Detected Peak | `-3 dB` Width | Null-to-Null Width | Measured PSL | Leaked Power (`benchPad = 1`) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Rectangular** | `90 Hz` | `8.79 Hz (0.88 b)` | `21.36 Hz (2.14 b)` | `-13.6 dB` | `0.00%` |
| **Hann** | `90 Hz` | `14.33 Hz (1.43 b)` | `39.67 Hz (3.97 b)` | `-31.8 dB` | `0.00%` |
| **Hamming** | `90 Hz` | `12.95 Hz (1.30 b)` | `51.88 Hz (5.19 b)` | `-42.9 dB` | `0.00%` |
| **Blackman** | `90 Hz` | `16.36 Hz (1.64 b)` | `61.04 Hz (6.10 b)` | `-58.2 dB` | `0.00%` |
| **Flat-Top** | `90 Hz` | `37.20 Hz (3.72 b)` | `115.97 Hz (11.60 b)` | `-93.1 dB` | `0.00%` |
| **Bartlett** | `90 Hz` | `12.70 Hz (1.27 b)` | `39.67 Hz (3.97 b)` | `-26.6 dB` | `0.39%` |

*(Raw `0A_Voltage` swings `0.0043 V` to `2.5001 V` with `1.2501 V` DC mean, 9 cycles over `0.10 s`. `0A_Current` and `0B_Current` are open-circuit noise floors around `-0.0001 A` to `-0.0002 A`.)*

---

## 5. Implementation Notes & Code-vs-Docs Details

Key nuances worth knowing when walking through the repository:

1. **Question:** *"On Coherent Lock, the top bar says `LEAKED POWER: 0.00%`, yet the table row for Rectangular says `9.63%`. Why?"*  
   **Answer:** **Intentional consequence of zero-padding.** The top telemetry uses the user's `zeroPadFactor = 1` (`nFFT = 200`), where all other DFT bins land on the exact zeros of Rectangular's Dirichlet kernel → `0.00%`. The benchmark table computes every window with `benchPad = 4` for `N <= 1024` (`nFFT = 800`, [src/App.jsx#L365-L367](src/App.jsx#L365-L367)), which samples *between* the original DFT bins and reveals the underlying continuous DTFT sidelobe energy (`9.63%`).

2. **Question:** *"Why does Blackman's Null-to-Null Width jump from `6.05 bins` (`N = 200`) to `8 bins` (`N = 210`), and its PSL drop from `-58.1` to `-59.4 dB`?"*  
   **Answer:** At `N = 210` with `interpSize = 4096`, the 1st null near `3` bins (`k = 59`) is `-96.25 dB`, while the **2nd** null near `4` bins (`k = 78`) happens to land right on a grid point at **`-108.23 dB`**. Because `quantifyWindowMetrics` searches `[0.70 * 3, 1.45 * 3] = [2.1, 4.35]` bins for the *global minimum* rather than stopping at the *first local minimum*, it picks the 2nd null (`4 bins × 2 = 8 bins`) and then measures the 2nd sidelobe (`-59.4 dB`) instead of the 1st (`-58.1 dB`). *Fix:* break on the first local minimum (when `winDB[k] > winDB[k-1]` after dropping below e.g. `-40 dB`) or shrink `searchEnd` to `1.15 * mainLobeBins`.

3. **Question:** *"The Two-Tone tooltip in `TopBar.jsx` says `-32 dB @ +18 Hz`, while the dropdown and peak say `250 Hz`. Which is it?"*  
   **Answer:** The actual signal in [src/App.jsx#L282](src/App.jsx#L282) calls `generateSignal(..., f2 = 250, amp2 = 0.025)`, so the plotted weak tone is at **`250 Hz`** (`-32.04 dB`). The dropdown in `InstrumentRack.jsx` matches the real code (`250 Hz`); the `TopBar.jsx` tooltip and `dspEngine.js` inline comment are leftover text from an earlier `+18 Hz` experiment (and `+18 Hz` is still the fallback if `f2` is omitted).

4. **Question:** *"The bottom status bar says `ZERO-PADDED FFT: 8192 BINS`, and `dspEngine.js` defaults to `8192`, so why is `4096` passed in `App.jsx`?"*  
   **Answer:** `quantifyWindowMetrics` defaults to `N_interp = 8192`, while [src/App.jsx#L368](src/App.jsx#L368) passes `4096` for snappy live updates on small captures. For large captures (like `N = 10,000`), `quantifyWindowMetrics` dynamically promotes `interpSize` to the next power of 2 covering `>= Math.min(65536, N * 4)` (`65536` at `N = 10,000`), so sidelobe peaks stay accurate without overflowing the buffer.

5. **Question:** *"The README mentions HTML5 Canvas and Lucide Icons, yet `package.json` only lists React and Recharts."*  
   **Answer:** The final UI uses **Recharts** (which renders responsive **SVG** charts with built-in tooltips/legends) and native Unicode emojis instead of Lucide/raw Canvas — the README tech-stack bullets were left over from an earlier draft.

6. **Question:** *"Why do Hann/Hamming/Blackman/Flat-Top divide by `N`, while Bartlett divides by `N - 1`?"*  
   **Answer:** Dividing by `N` produces the **periodic (DFT-even)** window, preferred in FFT spectral analysis because it treats the frame as one period of a periodic extension. Bartlett uses the **symmetric** form (`N - 1`) so both endpoints strictly equal zero.

*(Future improvements:)*
- `toggleMicrophone` cleanup clears the `80 ms` interval on unmount, and could also call `stream.getTracks().forEach(t => t.stop())` and `audioCtx.close()` in the unmount `useEffect`.
- `nFFT = (magDB.length - 1) * 2` assumes even `nFFT` (off by 1 if called directly with odd `nFFT`).
- `Leaked Power` counts only the single highest peak's main lobe, so on `square`, `multi_tone`, and `two_tone`, legitimate secondary tones/harmonics are folded into "leaked power" (`+0.06%` on `two_tone`).
- `index.html` links `/vite.svg` and `/manifest.json` with leading `/` — for strict subpath GitHub Pages PWA resolution they should be `./vite.svg` and `./manifest.json` (matching `base: './'`).
- On `pp2-data.csv` (`90 Hz` inside `0–50,000 Hz` Nyquist), adding a Frequency Span / X-axis Zoom control on Trace B would visually spread out the low-frequency main lobe and sidelobes.

---

## 6. High-Probability Viva Questions & Model Answers

### A. DSP Theory & Windowing Trade-offs
1. **What is spectral leakage and why does it happen?**  
   Truncating an infinite signal to duration $T = N/f_s$ multiplies it in time by a finite window $w[n]$. By the convolution theorem, multiplication in time equals convolution in frequency with $W(e^{j\omega})$. When $k = f_0 T \notin \mathbb{Z}$, the DFT's implicit periodic extension has a step discontinuity at the boundary, and energy spreads from $f_0$ into adjacent sidelobes.
2. **Explain the main-lobe width vs side-lobe level trade-off.**  
   Narrower main lobe = better **frequency resolution** (distinguishing two close equal-amplitude tones). Lower sidelobes = better **dynamic range** (detecting a weak tone next to a strong tone). Rectangular gives the sharpest main lobe (`0.89 bins` at `-3 dB`) but high sidelobes (`-13.3 dB`); Blackman/Flat-Top crush sidelobes (`-58.1` / `-93.0 dB`) at the cost of wide main lobes (`1.64` / `3.72 bins`).
3. **Does zero-padding increase frequency resolution?**  
   **No.** Fundamental physical resolution is fixed at $\Delta f \approx 1/T = f_s/N$ (depends only on observation duration $T$). Zero-padding strictly interpolates more points along the *same* continuous DTFT curve, reducing scalloping loss and exposing nulls/sidelobes (demonstrated by `8x Zero-Pad`).
4. **What is scalloping loss, and which window fixes it?**  
   When a tone falls halfway between DFT bins (`k = 10.5`), the sampled peak is lower than the true `0 dB` amplitude (`-3.92 dB` for Rectangular, `-1.42 dB` for Hann). **Flat-Top** has an ultra-broad flat crest (`< 0.01 dB` ripple), making it ideal for **amplitude calibration**.
5. **What is Coherent Gain normalization, and why divide by `N * CG`?**  
   Tapering windows attenuate signal edges (e.g., Hann has `CG = 0.5`, Blackman `0.42`, Flat-Top `0.2156`). Without dividing by `CG`, every window's peak would drop below `0 dB`, making sidelobe comparisons misleading. Normalizing by `(N * CG) / 2` (for interior bins) pins a unit coherent sine wave to **`1.0` (`0 dB`)** for every window.
6. **Why does Rectangular decay slowly (`-6 dB/oct`) while Hann decays fast (`-18 dB/oct`)?**  
   Asymptotic sidelobe roll-off depends on the smoothness (number of continuous derivatives) of the window at the endpoints. Rectangular jumps discontinuously (`-6 dB/oct`); Hamming has small edge pedestals (`0.08`, cancelling the 1st sidelobe to `-42.7 dB` but still `-6 dB/oct` far out); Hann and Blackman touch `0` smoothly with zero slope (`-18 dB/oct`).
7. **Why check `isCoherent` using `actualT = N / fs` instead of slider `duration`?**  
   Discrete arrays must have an integer sample count $N = \text{round}(f_s \cdot T)$. A slider value can produce a slightly different `actualT = N / fs`, so coherence depends strictly on $k = f_0 \cdot (N / f_s)$ being an integer within tolerance `1e-4`.
8. **Why do DC (`k = 0`) and Nyquist (`k = nFFT/2`) NOT get multiplied by 2?**  
   Every interior frequency $k$ has a complex-conjugate twin at $N - k$ (negative frequency) holding half the amplitude of a real sinusoid. DC and Nyquist sit on the real axis with no separate conjugate twin, so doubling them would overestimate amplitude by `+6 dB`.

### B. Algorithms & Code Implementation
9. **Why implement Bluestein's algorithm instead of just Radix-2 FFT?**  
   Radix-2 requires $N = 2^m$. Real captures (`210`, `150`, or `10000` samples) are non-powers of 2. Secretly zero-padding to `256` changes bin spacing and breaks exact coherent-lock demonstrations. Bluestein computes the **exact** $N$-point DFT for any integer $N$ in $O(N \log N)$ time.
10. **Time complexity of naive DFT vs Radix-2 FFT vs Bluestein?**  
    Naive DFT: $O(N^2)$. Radix-2: $O(N \log N)$ (powers of 2 only). Bluestein: $O(m \log m)$ where $m$ is the smallest power of 2 $\ge 2N - 1$ (so $m < 4N$), which is still $O(N \log N)$.
11. **Why `(i * i) % (2 * n)` inside `bluesteinFFT`?**  
    Since $e^{\pm j \pi k / n}$ has period $2n$ in $k$, taking modulo $2n$ keeps phase angles in $[0, 2\pi)$ and prevents floating-point precision loss for large $i^2$.
12. **Walk through bit-reversal in `fftRadix2`.**  
    The iterative DIT Cooley-Tukey algorithm combines even/odd sub-transforms from the bottom up. Input index `i` swaps with its bit-reversed index `j` (e.g., for `N = 8`, `001₂ -> 100₂`, swapping `1` and `4`). Only swapping when `i < j` avoids swapping any pair twice.
13. **Why 3-point parabolic interpolation for standard windows, and midpoint for Flat-Top?**  
    A parabola through the peak bin and its two neighbors estimates sub-bin offset $\delta \in [-0.5, 0.5]$ without a giant FFT. Flat-Top's broad flat crest makes curvature $\alpha - 2\beta + \gamma \approx 0$ unstable, so we collect all bins within `0.5 dB` of max and take their symmetric midpoint.
14. **Why clamp `Math.max(lin, 1e-6)` before `20 * Math.log10(...)`?**  
    At exact Dirichlet nulls, `lin ≈ 0`. `log10(0)` returns `-Infinity`, which breaks Recharts SVG scaling and CSV output. Clamping at `1e-6` produces a clean `-120 dB` floor.
15. **Why use `Float64Array`?**  
    Typed arrays store unboxed 64-bit IEEE-754 floats contiguously in memory — faster arithmetic, less RAM, predictable performance, and minimal GC overhead compared to boxed JS `Array` objects.

### C. React, Frontend & Deployment
16. **Why wrap the DSP computation in `useMemo`?**  
    Pure UI changes (`theme`, sidebar toggle) skip expensive FFT and 6-window benchmark recomputation completely.
17. **Why `useRef` instead of `useState` for `micIntervalRef` and `audioCtxRef`?**  
    Timer IDs and `AudioContext` handles are mutable side-effect references that shouldn't trigger React re-renders.
18. **Why downsample `timeData` (`<= 512`) and `spectrumData` (`<= 1024`) before Recharts?**  
    Recharts renders DOM SVG path nodes; keeping arrays compact ensures smooth hover and dragging while all math (`MetricsTable`, `TelemetryBar`) runs on the **full** un-decimated arrays.
19. **Why `isAnimationActive={false}` on every `<Line>`?**  
    Avoids Recharts' default ~1.5 s transition animation lagging behind live microphone frames or slider drags.
20. **How did you fix the GitHub Pages deployment failure?**  
    [.github/workflows/deploy.yml](.github/workflows/deploy.yml) splits CI into two jobs (`build` then `deploy` with `needs: build`) with a 5-second sleep + retry if `actions/deploy-pages@v4` hits artifact visibility lag. `base: './'` in `vite.config.js` makes asset URLs relative for subpath hosting.

### D. Real Hardware CSV Import (`PixelPulse2` Engineering Questions)
21. **Importing a PixelPulse2 CSV originally caused a blank screen — what were the root causes?**  
    (1) `quantifyWindowMetrics` ran `real.set(w)` into a fixed `Float64Array(4096)`, throwing an uncaught `RangeError` whenever `N > 4096` (and with no `ErrorBoundary`, React unmounted the whole UI).  
    (2) Naive `split(/[\s,]+/).map(parseFloat)` turned header tokens like `0A_Voltage` into `0` and interleaved all 4 columns into one `40,004`-sample array.  
    (3) Unipolar `0–2.5 V` signals clipped off the hardcoded `[-1.2, 1.2]` Y-axis and pushed peak detection to `0 Hz` (DC).
22. **Why use `STRICT_NUMBER_RE` instead of `!isNaN(parseFloat(cell))`?**  
    JavaScript's `parseFloat("0A_Voltage")` stops at `'A'` and returns `0` (NOT `NaN`!). `STRICT_NUMBER_RE` guarantees the **entire** cell is a valid decimal or scientific-notation number, so alphanumeric column headers are never mistaken for samples.
23. **Why peak-preserving bucket decimation instead of simple stride `k += freqStep` in `spectrumData`?**  
    On `pp2-data.csv` (`N = 10,000`, `numBins = 5001`, `freqStep = 5`), simple stride picks bins `0, 5, 10, 15, ...` and completely **skips** the true `90 Hz` peak at bin **`9`**. Picking the maximum `CH1` magnitude inside each 5-bin bucket keeps `<= 1024` SVG points without ever dropping sharp narrowband peaks.
24. **Why decode uploaded CSV/TXT via `ArrayBuffer` + BOM check + `TextDecoder` instead of `file.text()`?**  
    Files saved by PowerShell/Excel on Windows (including this repo's own `sample_signal.csv`) can be **UTF-16LE** (`0xFF 0xFE` BOM with null bytes between ASCII characters). Detecting the BOM chooses `utf-16le`, `utf-16be`, or `utf-8` reliably.
25. **Why lock `N` to `customSamples.length` when changing `fₛ`, and bound `effectiveZeroPad` / `benchPad`?**  
    If a user loads `10,000` samples and switches `fₛ` from `1000` to `100000 Hz`, recomputing `N = round(fs * duration)` would jump to `1,000,000` samples and OOM the tab. Updating `duration = customSamples.length / val` keeps `N = 10,000` fixed while rescaling the frequency axis. Bounding `effectiveZeroPad` (`<= 32768 / N`) and `benchPad` (`4 → 2 → 1`) keeps all 6 windows computing in `~68 ms`.

---

## 7. Quick Code Modification Reference

Common targeted changes and where they live in the codebase:

- **Add a 7th window (e.g., Nuttall or Exact Blackman):**
  1. Add entry to `WINDOW_SPECS` in [src/dspEngine.js](src/dspEngine.js#L31-L38). (`WINDOW_TYPES`, `WINDOW_COLORS`, dropdowns, checkboxes, and `MetricsTable` populate automatically.)
  2. Add a `case` inside `generateWindow()` switch ([src/dspEngine.js](src/dspEngine.js#L67-L88)).
  - *Exact Blackman coefficients:* `0.42659 - 0.49656 * Math.cos(p) + 0.07685 * Math.cos(2 * p)`.
- **Fix the Blackman `N=210` null-search jump (`8 bins -> 6 bins`):**
  In `quantifyWindowMetrics` ([src/dspEngine.js](src/dspEngine.js#L495-L507)), tighten `searchEnd` from `1.45` to `1.15` (or stop at the first local minimum where `winDB[k] < winDB[k-1] && winDB[k] <= winDB[k+1]`).
- **Make Two-Tone Masking use `f0 + 18 Hz` instead of fixed `250 Hz`:**
  In [src/App.jsx](src/App.jsx#L282), change `250` to `f0 + 18`, and update the dropdown label in [src/components/InstrumentRack.jsx](src/components/InstrumentRack.jsx#L47).
- **Add a new Preset (e.g., `Linear` amplitude scale or `Flat-Top` calibration):**
  Add an `else if (preset === '...')` branch inside `applyPreset` in [src/App.jsx](src/App.jsx#L213-L255) and a matching button in [src/components/TopBar.jsx](src/components/TopBar.jsx).
- **Fix `N_interp` label mismatch between `App.jsx` and `StatusBar.jsx`:**
  Change `4096` to `8192` at [src/App.jsx](src/App.jsx#L368) (or update text in [src/components/StatusBar.jsx](src/components/StatusBar.jsx#L9) to `4096`).

---

## 8. Suggested 4-Day Study Plan

- **Day 1 — DSP Theory & Mental Math:** Review the 6 windows, convolution theorem, coherent vs non-coherent sampling, coherent gain, scalloping loss, and zero-padding vs resolution (Section 6A).
- **Day 2 — `dspEngine.js` Cold Walkthrough:** Trace `generateWindow`, `fftRadix2` (bit-reversal + butterfly), `parseSignalCSV`, `bluesteinFFT` (algebraic identity + `% 2n` + symmetric `b` array), `computeSpectrum`, and `quantifyWindowMetrics` (dynamic `interpSize` + parabolic + Flat-Top midpoint) without notes.
- **Day 3 — `App.jsx`, Hardware Import & Notes:** Trace `useMemo`, `effectiveZeroPad`/`benchPad`, peak-preserving bucket decimation, BOM-aware file upload, DC removal, `ErrorBoundary`, Web Audio mic pipeline, CI/CD workflow, and Sections 5 & 6D.
- **Day 4 — Dress Rehearsal (20 min):** Open the live app, run through all 4 presets (`Coherent Lock` → `Half-Bin Leakage` → `Two-Tone Masking` → `8x Zero-Pad` → `All Windows (6x)`), import `pp2-data.csv` (toggle `Remove DC Offset`, switch channels, switch windows via sidebar dropdowns), click `Export CSV`, and practice answering Section 6 questions aloud.
