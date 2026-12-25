# SP09 Spectral Leakage Analyzer — Complete Viva Preparation Guide

> **Codebase Snapshot:** `sp09-spectral` at commit `19fcc00`  
> **Live URLs:** [GitHub Pages](https://sayan2b1.github.io/sp09-spectral/) · [Vercel Mirror](https://sp09-spectral.vercel.app)  
> **Tech Stack:** React 18 · Vite 5 · Recharts 2 (SVG) · Pure JS DSP Engine (zero external math libraries) · Web Audio API · GitHub Actions + Vercel

---

## 1. Architecture & Data Flow (Memorize This First)

If the instructor says *"Walk me through how your code works from slider move to graph update"*, trace this exact pipeline:

```mermaid
flowchart TD
    A["User Input (Slider, Preset, Mic, WAV/CSV)"] --> B["React State in App.jsx"]
    B --> C["Sample Count N = max(16, round(fs * T))"]
    C --> D["useMemo DSP Pipeline"]
    D --> E["generateSignal() -> Float64Array x[n]"]
    E --> F["computeSpectrum(x, CH1, fs, zeroPadFactor)"]
    E --> G["computeSpectrum(x, CH2 or all 6, fs, zeroPadFactor)"]
    E --> H["Benchmark Loop (6 windows, zeroPad=4)"]
    F --> I["generateWindow() + Coherent Gain (cg)"]
    I --> J["Zero-pad to nFFT = N * zeroPadFactor"]
    J --> K["bluesteinFFT() -> Exact DFT (uses fftRadix2)"]
    K --> L["Single-sided scaling -> Linear & dB + Leaked Power %"]
    H --> M["quantifyWindowMetrics(wType, N, fs, magDb, 4096)"]
    L --> N["Decimated Arrays (timeData <=512, spectrumData <=1024)"]
    M --> O["MetricsTable & CSV Export"]
    N --> P["TimeDomainChart & SpectrumChart (Recharts SVG)"]
    L --> Q["TelemetryBar (5 live readouts)"]
```

### File-by-File Map (One-Line Pitch per File)

| File | Role in the Project |
| :--- | :--- |
| [src/dspEngine.js](src/dspEngine.js) | **The Brain.** Pure JS DSP math: window generation, signal synthesis, Cooley-Tukey Radix-2 FFT, Bluestein arbitrary-$N$ FFT, coherent-gain spectrum, and window/peak quantification. |
| [src/App.jsx](src/App.jsx) | **The Controller.** Holds all React state, handles Live Mic (`Web Audio API`) & file uploads (`.csv`/`.txt`/`.wav`/`.mp3`), preset switching, `useMemo` DSP execution, CSV export, theme & responsive drawer state. |
| [TopBar.jsx](src/components/TopBar.jsx) | Controls drawer toggle, Dark/Light theme button, brand badge, 4 preset buttons, Live Mic toggle, Export CSV button. |
| [TelemetryBar.jsx](src/components/TelemetryBar.jsx) | 5-cell live readout strip: `SAMPLES / FFT`, `CYCLES (k = f0·T)`, `BIN ALIGNMENT`, `CH1 PSLL`, `LEAKED POWER` (all with hover `title` hints). |
| [InstrumentRack.jsx](src/components/InstrumentRack.jsx) | Left sidebar with 3 panel sections: Input Signal Source, Window & Capture Duration (CH1/CH2 or All 6 checklist), FFT Display & DTFT Scaling. |
| [TimeDomainChart.jsx](src/components/TimeDomainChart.jsx) | Trace A Recharts SVG line chart plotting `Raw Input`, `Window Envelope`, and `Windowed Signal` vs time (`s`). |
| [SpectrumChart.jsx](src/components/SpectrumChart.jsx) | Trace B Recharts SVG chart plotting single-sided magnitude (`dB` or `linear`) up to Nyquist (`fs / 2`). Dark mode colors CH2 Rectangular amber `#fbbf24` dashed for contrast. |
| [MetricsTable.jsx](src/components/MetricsTable.jsx) | Benchmark table showing Theoretical PSLL, `-3 dB` width, Null-to-Null width, Measured PSL badge, Leaked Power (%) badge, and Detected Peak (`Hz`). |
| [StatusBar.jsx](src/components/StatusBar.jsx) | Bottom status strip displaying live/synthetic state, bin spacing `fs/N`, `8192` label, and course tag. |
| [src/index.css](src/index.css) | CSS custom properties (`[data-theme="dark"]` / `[data-theme="light"]`), flexbox workbench layout, responsive off-canvas drawer below `1024px` or portrait orientation. |
| [vite.config.js](vite.config.js) | Sets `base: './'` so built asset paths work on both root (`/`) on Vercel and subpath (`/sp09-spectral/`) on GitHub Pages. |
| [deploy.yml](.github/workflows/deploy.yml) | Two-stage GitHub Pages pipeline (`build` -> `deploy` with `needs: build`) plus a 5-second retry if artifact metadata lags. |

---

## 2. Deep Dive: `src/dspEngine.js` (Line-by-Line)

Everything uses **`Float64Array`** instead of plain JS arrays — IEEE-754 double precision (`~15–17` decimal digits), contiguous memory, no garbage collection churn during FFT loops.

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

### B. `generateWindow(wType, N)` (Lines 49–88)
- Handles edge cases `N <= 0` (empty array) and `N === 1` (`[1.0]`).
- Uses `p = (2 * Math.PI * n) / N` (**DFT-periodic / asymmetric form**!) for `Hann`, `Hamming`, `Blackman`, `Flat-Top`.
  - **Why divide by `N` instead of `N - 1`?** In DFT spectral analysis, dividing by `N` makes the window periodic with period `N`, meaning `w[N]` would equal `w[0]`, preserving exact orthogonality across DFT bins (this is identical to `scipy.signal.windows.hann(N, sym=False)` or MATLAB's `'periodic'` flag).
- Note: `Bartlett` (line 82) uses `N - 1` (symmetric form, so both endpoints `n = 0` and `n = N - 1` equal `0`).

### C. `generateSignal(type, N, fs, f0, f2 = 250, amp2 = 0.025, customSamples = null)` (Lines 94–138)
- **`custom`**: wraps/tiles `customSamples[n % len]` to fill `N` samples.
- **`sine`**: $\sin(2\pi f_0 t_n)$ where $t_n = n / f_s$.
- **`two_tone` / `dualsine`**: $\sin(2\pi f_0 t_n) + a_2 \sin(2\pi f_2 t_n)$. Called from `App.jsx` line 215 with `f2 = 250`, `amp2 = 0.025`. Since $20\log_{10}(0.025) = -32.04\text{ dB}$, the weak tone is at **`-32 dB` at `250 Hz`**. (If `f2` were falsy/0, it falls back to `f0 + 18.0`.)
- **`square`**: hard threshold `sin(...) >= 0 ? 1 : -1` (ideal square wave containing odd harmonics $f_0, 3f_0, 5f_0, \dots$ — above Nyquist they alias!).
- **`multi_tone`**: $f_0$ (`1.0`), $1.5 f_0$ (`0.4`), $2.2 f_0$ (`0.15`).
- **`chirp`**: Linear FM sweep from `fStart = 20 Hz` to `fEnd = max(70, fs/2 - 20)`. Instantaneous frequency is $f(t) = f_{\text{start}} + 2 k t$ where `chirpRate` $k = \frac{f_{\text{end}} - f_{\text{start}}}{2T}$, so integrating gives phase $2\pi(f_{\text{start}} t + k t^2)$!

### D. `fftRadix2(re, im, inverse = false)` (Lines 143–187)
- **Iterative, in-place Cooley-Tukey Decimation-In-Time (DIT) FFT**, complexity $O(n \log n)$ for power-of-2 lengths.
- **Step 1 — Bit-reversal permutation (lines 145–153):** Reorders indices in-place using bitwise carry propagation so butterfly stages work on contiguous pairs without recursion overhead.
- **Step 2 — Butterfly stages (lines 156–178):** Loops `len = 2, 4, 8, ..., n` (`half = len >> 1`). Computes twiddle factor step `wLen = exp(±j 2π / len)`. For each pair `(u, v)`:
  - `u' = u + w·v`
  - `v' = u - w·v`
  - Multiplies `w *= wLen` incrementally to avoid calling `Math.cos`/`Math.sin` inside the inner loop.
- **Step 3 — Inverse scaling (lines 180–185):** When `inverse = true`, `sign` flips from `-1` to `+1` and every output element is divided by `n`.

### E. `bluesteinFFT(inputReal)` (Lines 193–250)
**Favorite viva question — know this cold!**
- Standard Radix-2 FFT only works when $N = 2^m$. If the user picks $T = 0.21\text{ s}, f_s = 1000\text{ Hz}$, then $N = 210$ (NOT a power of 2!). If you secretly zero-padded `210` to `256`, bin spacing would change from `4.76 Hz` to `3.91 Hz` and you could never demonstrate exact coherent lock!
- **Shortcut (lines 199–202):** `(n & (n - 1)) === 0` checks if `n` is a power of 2 in $O(1)$ bitwise arithmetic — runs `fftRadix2` directly.
- **Chirp-Z Identity:** Rewrite $nk$ using $nk = \frac{n^2 + k^2 - (k - n)^2}{2}$:
  $$X[k] = e^{-j\frac{\pi k^2}{N}} \sum_{n=0}^{N-1} \left( x[n]\, e^{-j\frac{\pi n^2}{N}} \right) e^{+j\frac{\pi (k - n)^2}{N}}$$
- **Modulo trick (line 211):** `const angle = (Math.PI * ((i * i) % (2 * n))) / n;` — because $e^{\pm j \pi m / n}$ has period $2n$ in $m$, reducing `i² mod 2n` avoids floating-point precision loss from large angles!
- **Linear Convolution via Circular FFT (lines 205–241):**
  1. Choose smallest power of 2 $m \ge 2n - 1$ (prevents circular wrap-around aliasing!).
  2. Fill `a[i] = x[i] · e^{-jθ_i}` for $0 \le i < n$ (zeros elsewhere).
  3. Fill `b[0] = 1`, and symmetrically `b[i] = b[m - i] = e^{+jθ_i}` for $1 \le i < n$ (covers negative lags $k - n < 0$ cleanly in circular convolution!).
  4. Compute `IFFT(FFT(a) · FFT(b))` via `fftRadix2`.
  5. Post-multiply first $n$ samples by `e^{-jθ_i}`.
- **Time complexity:** $O(m \log m) = O(N \log N)$ because $m < 4N$. Space complexity: $O(N)$.

### F. `computeSpectrum(x, windowType, fs, zeroPadFactor = 1)` (Lines 256–314)
1. **Window multiplication & Coherent Gain (lines 261–266):**
   $$y[n] = x[n] \cdot w[n], \qquad CG = \frac{1}{N}\sum_{n=0}^{N-1} w[n]$$
2. **Zero-padding (lines 268–270):** `nFFT = N * zeroPadFactor`. Trailing zeros are appended *after* windowing (so you don't distort the window shape!).
3. **Single-sided FFT & normalization (lines 272–286):**
   - `numBins = floor(nFFT / 2) + 1` (covers `0 Hz` up to Nyquist `fs / 2`).
   - DC (`k = 0`) and Nyquist (`k = numBins - 1` when `nFFT` is even) divide by `N * cg`.
   - All interior bins divide by `(N * cg) / 2` (factor of 2 recovers the discarded negative-frequency energy so a unit sine wave `sin(2πf0t)` peaks at `1.0` linear = `0 dB`!).
   - Floor clamp `Math.max(lin, 1e-6)` prevents `log10(0) = -Infinity`, flooring dB at **`-120 dB`**.
4. **Leaked Power Ratio % (lines 288–303):**
   - Sums `magLinear[k]²` across all single-sided bins -> `totalPower`.
   - Sums `magLinear[k]²` inside `[peakIdx - halfLobe, peakIdx + halfLobe]` where `halfLobe = mainLobeBins * zeroPadFactor` -> `mainPower`.
   - `leakedPowerRatio = max(0, (1 - mainPower / totalPower) * 100)`.

### G. `quantifyWindowMetrics(wType, N, fs, magDB, N_interp = 8192)` (Lines 319–448)
This function computes two **separate** things:
1. **Window Kernel Metrics** (computed from the FFT of the pure window `w`, zero-padded to `N_interp` — called with `4096` from `App.jsx`!):
   - **`-3 dB` Main-Lobe Width (lines 335–343):** Finds first bin where `winDB[k] <= -3.0103` ($20\log_{10}(1/\sqrt{2})$), linearly interpolates the fractional bin crossing `k3dB`, then doubles it (`2 * k3dB * fs / N_interp`) for two-sided width.
   - **Null-to-Null Width (lines 345–359):** Searches `winDB` in `[0.70 * m, 1.45 * m]` (in interpolated bins, where `m = mainLobeBins * (N_interp / N)`) for the minimum value `kNull`, doubles it.
   - **Measured PSL (lines 361–367):** Starts at `kNull + 3` (skips the null floor itself) and finds the maximum `winDB[k]` up to `halfInterp`.
2. **Signal Peak Detection** (computed from the signal's `magDB` array):
   - **Normal windows (lines 405–421):** 3-point parabolic interpolation around `peakIdx` with `α = magDB[k-1]`, `β = magDB[k]`, `γ = magDB[k+1]`:
     $$\delta = \frac{1}{2} \cdot \frac{\alpha - \gamma}{\alpha - 2\beta + \gamma}, \qquad f_{\text{peak}} = (k + \delta) \cdot \frac{f_s}{n_{\text{FFT}}}$$
     - Coherent snap guard: if `|δ| < 0.08` and `|rawFreq - nearestCoherent| < 1e-3`, snap to `nearestCoherent` to ignore tiny negative-frequency leakage pull.
   - **`Flat-Top` special case (lines 385–403):** Standard 3-point parabola fails on a flat crest! Instead, collects all bins within **`0.5 dB`** of `maxVal` (within `±20` bins of `peakIdx`, capped at `magDB.length / 4`) and takes the symmetric midpoint `(crest[0] + crest[crest.length - 1]) / 2.0`, snapping to `nearestCoherent` when aligned.

---

## 3. Deep Dive: `src/App.jsx` & Web Platform Features

- **Exact Sample Count vs Slider Duration (lines 208–211):**
  - `N = Math.max(16, Math.round(fs * duration))`
  - `actualT = N / fs` (uses `actualT`, NOT raw slider `duration`, so `cycles = f0 * actualT` is mathematically exact for the discrete array!)
  - `isCoherent = Math.abs(cycles - Math.round(cycles)) < 1e-4`
- **Performance Optimization (`useMemo`, lines 214–288):**
  - Caches all spectra and benchmark calculations. `theme` and `isSidebarOpen` are intentionally excluded from the dependency array so UI toggles never re-run Bluestein FFTs.
  - Plot decimation: `timeData` caps at `~512` points, `spectrumData` caps at `~1024` points so Recharts SVG stays responsive (the full un-decimated arrays feed `MetricsTable` and telemetry!).
  - All Recharts `<Line>` tags set `isAnimationActive={false}` to eliminate lag during slider dragging.
- **Preset Latching (lines 157–205):**
  - Clicking a preset calls `applyPreset(...)` and sets `activePreset` (highlighting it with a pulsing dot).
  - Manual parameter wrappers (`onSetF0`, `onSetDuration`, etc.) call `setActivePreset(null)` so the preset badge unlatches immediately when you customize any control.
- **Live Microphone Stream (`toggleMicrophone`, lines 86–117):**
  - Requests permission via `navigator.mediaDevices.getUserMedia({ audio: true })`.
  - Connects `MediaStreamSource` -> `AnalyserNode` (`fftSize = 512`).
  - Reads time-domain floats with `analyser.getFloatTimeDomainData(buffer)` every `80 ms` (`~12.5 Hz`) via `setInterval`.
- **File Upload (`handleFileUpload`, lines 126–154):**
  - `.csv` / `.txt`: splits on `/[\s,]+/`, filters out `NaN`, adopts `duration = nums.length / fs` (keeps current `fs`). Sample file [sample_signal.csv](sample_signal.csv) contains `128` samples.
  - `.wav` / `.mp3`: decodes via `AudioContext.decodeAudioData`, grabs mono channel `0`, slices up to `1024` samples starting at `min(1000, floor(length / 4))` (skips leading silence), and adopts `audioCtx.sampleRate`.
- **CSV Export (`exportMetricsCSV`, lines 291–300):**
  - Builds CSV string in memory, wraps in `new Blob(..., { type: 'text/csv' })`, generates temporary URL via `URL.createObjectURL`, programmatically clicks a synthetic `<a>` download tag.
- **Theming & Responsive Layout:**
  - `theme` persists in `localStorage` under `'sp09_theme'` and syncs to `<html data-theme="...">` + `<meta name="theme-color">`.
  - On touch devices, portrait screens, or width `< 1024px`, `isSidebarOpen` defaults to `false` (off-canvas slide drawer with backdrop).

---

## 4. Live Preset Numbers (Exact Output from `src/dspEngine.js`)

Know these numbers by heart for the demo — they came straight from running your `dspEngine.js`!

| Preset | Params (`f0, fs, T, N, k`) | CH1 / CH2 | `zeroPad` (`nFFT`) | Telemetry Leak | Table Leak (Rect / Hann / Blackman) | Key Observation |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| **Coherent Lock** | `50 Hz, 1000 Hz, 0.20 s, N=200, k=10.000` | Rect / Off | `1x` (`200`) | **`0.00%`** | `9.63%` / `0.05%` / `0.00%` | Every bin except bin `10` hits an exact Dirichlet null (`0%` leak). All 6 peaks read **`50 Hz`**. |
| **Half-Bin Leakage** | `50 Hz, 1000 Hz, 0.21 s, N=210, k=10.500` | Hann / Rect | `1x` (`210`) | **`0.05%`** | `9.62%` / `0.05%` / `0.00%` | Worst-case straddle. Rect leaks across the whole spectrum; Hann suppresses distant sidelobes sharply. Note Blackman shows `38.09 Hz (8 bins)`, `-59.4 dB` (see Note #2 in Section 5). |
| **Two-Tone Masking** | `50 Hz + 250 Hz (-32 dB), N=210, k=10.500` | Blackman / Rect | `2x` (`420`) | **`0.06%`** | `9.67%` / `0.11%` / `0.06%` | Weak tone adds `+0.06%` power ($0.025^2/(1+0.025^2)=0.0625\%$). Blackman reveals the `250 Hz` peak cleanly; Rect's sidelobes drown it out. |
| **8x Zero-Pad** | `50 Hz, 1000 Hz, 0.15 s, N=150, k=7.500` | Rect / Hann | `8x` (`1200`) | **`9.56%`** | `9.53%` / `0.05%` / `0.00%` | Smoothly traces the continuous DTFT lobes & nulls; proves zero-padding interpolates display without narrowing the physical main lobe. |

---

## 5. Implementation Notes & Code-vs-Docs Details

Key nuances worth knowing when walking through the repository:

1. **Question:** *"On Coherent Lock, the top bar says `LEAKED POWER: 0.00%`, yet the table row for Rectangular says `9.63%`. Why?"*  
   **Answer:** **Intentional consequence of zero-padding.** The top telemetry uses the user's `zeroPadFactor = 1` (`nFFT = 200`), where all other DFT bins land on the exact zeros of Rectangular's Dirichlet kernel → `0.00%`. The benchmark table computes every window with hardcoded `zeroPadFactor = 4` (`nFFT = 800`, [src/App.jsx#L273](src/App.jsx#L273)), which samples *between* the original DFT bins and reveals the underlying continuous DTFT sidelobe energy (`9.63%`).

2. **Question:** *"Why does Blackman's Null-to-Null Width jump from `6.05 bins` (`N = 200`) to `8 bins` (`N = 210`), and its PSL drop from `-58.1` to `-59.4 dB`?"*  
   **Answer:** At `N = 210` with `N_interp = 4096`, the 1st null near `3` bins (`k = 59`) is `-96.25 dB`, while the **2nd** null near `4` bins (`k = 78`) happens to land right on a grid point at **`-108.23 dB`**. Because `quantifyWindowMetrics` searches `[0.70 * 3, 1.45 * 3] = [2.1, 4.35]` bins for the *global minimum* rather than stopping at the *first local minimum*, it picks the 2nd null (`4 bins × 2 = 8 bins`) and then measures the 2nd sidelobe (`-59.4 dB`) instead of the 1st (`-58.1 dB`). *Fix:* break on the first local minimum (when `winDB[k] > winDB[k-1]` after dropping below e.g. `-40 dB`) or shrink `searchEnd` to `1.15 * mainLobeBins`.

3. **Question:** *"The Two-Tone tooltip in `TopBar.jsx` says `-32 dB @ +18 Hz`, while the dropdown and peak say `250 Hz`. Which is it?"*  
   **Answer:** The actual signal in `App.jsx` line 215 calls `generateSignal(..., f2 = 250, amp2 = 0.025)`, so the plotted weak tone is at **`250 Hz`** (`-32.04 dB`). The dropdown in `InstrumentRack.jsx` matches the real code (`250 Hz`); the `TopBar.jsx` tooltip and `dspEngine.js` inline comment are leftover text from an earlier `+18 Hz` experiment (and `+18 Hz` is still the fallback if `f2` is omitted).

4. **Question:** *"The bottom status bar says `ZERO-PADDED FFT: 8192 BINS`, and `dspEngine.js` defaults to `8192`, so why is `4096` passed in `App.jsx`?"*  
   **Answer:** `quantifyWindowMetrics` defaults to `N_interp = 8192`, while `App.jsx` line 274 explicitly passes `4096` to keep 6-window real-time recomputation snappy while dragging sliders (`0.24 Hz` spacing at `fs = 1000 Hz`, accurate enough for `-3 dB` and null metrics). The status bar label still reflects the default constant.

5. **Question:** *"The README mentions HTML5 Canvas and Lucide Icons, yet `package.json` only lists React and Recharts."*  
   **Answer:** The final UI uses **Recharts** (which renders responsive **SVG** charts with built-in tooltips/legends) and native Unicode emojis instead of Lucide/raw Canvas — the README tech-stack bullets were left over from an earlier draft.

6. **Question:** *"Why do Hann/Hamming/Blackman/Flat-Top divide by `N`, while Bartlett divides by `N - 1`?"*  
   **Answer:** Dividing by `N` produces the **periodic (DFT-even)** window, preferred in FFT spectral analysis because it treats the frame as one period of a periodic extension. Bartlett uses the **symmetric** form (`N - 1`) so both endpoints strictly equal zero. Changing `N - 1` vs `N` makes virtually no difference for large `N`, and a slight difference for very small `N`.

*(Future improvements:)*
- `toggleMicrophone` cleanup clears the `80 ms` interval on unmount, and could also call `stream.getTracks().forEach(t => t.stop())` and `audioCtx.close()` in the unmount `useEffect`.
- `nFFT = (magDB.length - 1) * 2` assumes even `nFFT` (always true when `MetricsTable` uses `zeroPad = 4`, could be off by 1 if called directly with odd `nFFT`).
- `Leaked Power` counts only the single highest peak's main lobe, so on `square`, `multi_tone`, and `two_tone`, legitimate secondary tones/harmonics are folded into "leaked power" (`+0.06%` on `two_tone`).
- `index.html` links `/vite.svg` and `/manifest.json` with leading `/` — for strict subpath GitHub Pages PWA resolution they should be `./vite.svg` and `./manifest.json` (matching `base: './'`).

---

## 6. High-Probability Viva Questions & Model Answers

### A. DSP Theory & Windowing Trade-offs
1. **What is spectral leakage and why does it happen?**  
   Truncating an infinite signal to duration $T = N/f_s$ multiplies it in time by a finite window $w[n]$. By the convolution theorem, multiplication in time equals convolution in frequency with $W(e^{j\omega})$. When $k = f_0 T \notin \mathbb{Z}$, the DFT's implicit periodic extension has a step discontinuity at the boundary, and energy spreads from $f_0$ into adjacent sidelobes.
2. **Explain the main-lobe width vs side-lobe level trade-off.**  
   Narrower main lobe = better **frequency resolution** (distinguishing two close equal-amplitude tones). Lower sidelobes = better **dynamic range** (detecting a weak tone next to a strong tone). Rectangular gives the sharpest main lobe (`0.89 bins` at `-3 dB`) but terrible sidelobes (`-13.3 dB`); Blackman/Flat-Top crush sidelobes (`-58.1` / `-93.0 dB`) at the cost of wide main lobes (`1.64` / `3.72 bins`).
3. **Does zero-padding increase frequency resolution?**  
   **No.** Fundamental physical resolution is fixed at $\Delta f \approx 1/T = f_s/N$ (depends only on observation duration $T$). Zero-padding strictly interpolates more points along the *same* continuous DTFT curve, reducing scalloping loss and exposing nulls/sidelobes (demonstrated by Preset 4: `8x Zero-Pad`).
4. **What is scalloping loss, and which window fixes it?**  
   When a tone falls halfway between DFT bins (`k = 10.5`), the sampled peak is lower than the true `0 dB` amplitude (`-3.92 dB` for Rectangular, `-1.42 dB` for Hann). **Flat-Top** has an ultra-broad flat crest (`< 0.01 dB` ripple), making it the gold standard for **amplitude calibration**.
5. **What is Coherent Gain normalization, and why divide by `N * CG`?**  
   Tapering windows attenuate signal edges (e.g., Hann has `CG = 0.5`, Blackman `0.42`, Flat-Top `0.2156`). Without dividing by `CG`, every window's peak would drop below `0 dB`, making sidelobe comparisons misleading. Normalizing by `(N * CG) / 2` (for interior bins) pins a unit coherent sine wave to **`1.0` (`0 dB`)** for every window.
6. **Why does Rectangular decay slowly (`-6 dB/oct`) while Hann decays fast (`-18 dB/oct`)?**  
   Asymptotic sidelobe roll-off depends on the smoothness (number of continuous derivatives) of the window at the endpoints. Rectangular jumps discontinuously (`-6 dB/oct`); Hamming has small edge pedestals (`0.08`, cancelling the 1st sidelobe to `-42.7 dB` but still `-6 dB/oct` far out!); Hann and Blackman touch `0` smoothly with zero slope (`-18 dB/oct`).
7. **Why do you check `isCoherent` using `actualT = N / fs` instead of slider `duration`?**  
   Discrete arrays must have an integer sample count $N = \text{round}(f_s \cdot T)$. A slider value might produce a slightly different `actualT = N / fs`, so coherence depends strictly on $k = f_0 \cdot (N / f_s)$ being an integer within tolerance `1e-4`.
8. **Why does DC (`k = 0`) and Nyquist (`k = nFFT/2`) NOT get multiplied by 2?**  
   Every interior frequency $k$ has a complex-conjugate twin at $N - k$ (negative frequency) holding half the amplitude of a real cosine/sine. DC and Nyquist sit on the real axis with no separate conjugate twin, so doubling them would overestimate their amplitude by `+6 dB`.

### B. Algorithms & Code Implementation
9. **Why did you implement Bluestein's algorithm instead of just using Radix-2 FFT?**  
   Radix-2 requires $N = 2^m$. Real capture times (e.g., `T = 0.21 s, fs = 1000 Hz -> N = 210` or `T = 0.15 s -> N = 150`) are non-powers of 2. Secretly zero-padding to `256` changes bin spacing and breaks exact coherent-lock demonstrations. Bluestein computes the **exact** $N$-point DFT for any integer $N$ in $O(N \log N)$ time.
10. **What is the time complexity of naive DFT vs Radix-2 FFT vs Bluestein?**  
    Naive DFT: $O(N^2)$. Radix-2: $O(N \log N)$ (powers of 2 only). Bluestein: $O(m \log m)$ where $m$ is the smallest power of 2 $\ge 2N - 1$ (so $m < 4N$), which is still $O(N \log N)$ — roughly `3×–4×` the runtime of a single Radix-2 FFT of length $N$.
11. **Why `(i * i) % (2 * n)` inside `bluesteinFFT`?**  
    Since $e^{\pm j \pi k / n}$ has period $2n$ in $k$, taking modulo $2n$ keeps the phase angle in $[0, 2\pi)$ and prevents catastrophic precision loss when $i^2$ becomes huge.
12. **Walk through how bit-reversal works in `fftRadix2`.**  
    The iterative DIT Cooley-Tukey algorithm combines even/odd sub-transforms from the bottom up. Input index `i` must move to its bit-reversed index `j` (e.g., for `N = 8`, `001₂ -> 100₂`, so index `1` swaps with `4`). Only swapping when `i < j` avoids swapping any pair twice.
13. **Why does `quantifyWindowMetrics` use `3-point` parabolic interpolation on dB, and why is Flat-Top different?**  
    A parabola fit through the peak bin and its two neighbors estimates the sub-bin offset $\delta \in [-0.5, 0.5]$ without running a massive FFT. On a Flat-Top window, the crest is deliberately flat across multiple bins, so curvature $\alpha - 2\beta + \gamma \approx 0$ makes parabolic interpolation unstable/noisy — instead we find all bins within `0.5 dB` of max and take their symmetric midpoint.
14. **Why do you clamp `Math.max(lin, 1e-6)` before `20 * Math.log10(...)`?**  
    At exact Dirichlet nulls, `lin ≈ 0`. `log10(0)` returns `-Infinity`, which breaks Recharts SVG axis scaling and JSON/CSV formatting. Clamping at `1e-6` gives a clean `-120 dB` floor (just below the `-110 dB` plot bottom).
15. **What is the purpose of `Float64Array`?**  
    Typed arrays store unboxed 64-bit IEEE-754 floats contiguously in memory — faster arithmetic, far less RAM, predictable performance, and zero GC overhead compared to boxed JS `Array` objects.

### C. React, Frontend & Deployment
16. **Why wrap the DSP computation in `useMemo`?**  
    It memoizes the FFT and 6-window benchmark outputs so pure UI changes (`theme` toggle, sidebar drawer toggle) skip expensive DSP recomputation completely.
17. **Why use `useRef` instead of `useState` for `micIntervalRef` and `audioCtxRef`?**  
    Updating a timer ID or `AudioContext` handle should NOT trigger a React re-render — `useRef` persists mutable objects cleanly across renders.
18. **Why downsample `timeData` (`>512`) and `spectrumData` (`>1024`) before passing to Recharts?**  
    Recharts renders DOM SVG path nodes. Passing 16,000 points makes hover tooltips and slider dragging sluggish. Decimation keeps the SVG crisp while keeping all mathematical metrics (`MetricsTable`, `TelemetryBar`) computed on the **full** un-decimated arrays.
19. **Why is `isAnimationActive={false}` set on every `<Line>`?**  
    Recharts animates line transitions over `~1.5 s` by default, which looks glitchy/laggy during real-time microphone streaming or dragging the frequency/duration sliders.
20. **How did you fix the GitHub Pages deployment failure?**  
    Previously, a single job ran upload + deploy or raced against artifact propagation. [.github/workflows/deploy.yml](.github/workflows/deploy.yml) splits CI into two jobs (`build` then `deploy` with `needs: build`) and includes a 5-second sleep + retry if `actions/deploy-pages@v4` fails due to artifact metadata visibility lag. And `base: './'` in `vite.config.js` makes asset URLs relative for subpath hosting.

---

## 7. Quick Code Modification Reference

Common targeted changes and where they live in the codebase:

- **Add a 7th window (e.g., Nuttall or Exact Blackman):**
  1. Add entry to `WINDOW_SPECS` in [src/dspEngine.js](src/dspEngine.js#L31-L38). (Everything else — `WINDOW_TYPES`, `WINDOW_COLORS`, dropdowns, checkboxes, and `MetricsTable` — populates automatically!)
  2. Add a `case` inside `generateWindow()` switch ([src/dspEngine.js](src/dspEngine.js#L64-L86)).
  - *Exact Blackman coefficients:* `0.42659 - 0.49656 * Math.cos(p) + 0.07685 * Math.cos(2 * p)`.
- **Fix the Blackman `N=210` null-search jump (`8 bins -> 6 bins`):**
  In `quantifyWindowMetrics` ([src/dspEngine.js](src/dspEngine.js#L345-L357)), tighten `searchEnd` from `1.45` to `1.15` (or detect the first local minimum where `winDB[k] < winDB[k-1] && winDB[k] <= winDB[k+1]`).
- **Make Two-Tone Masking use `f0 + 18 Hz` instead of fixed `250 Hz`:**
  In [src/App.jsx](src/App.jsx#L215), change `250` to `f0 + 18`, and update the dropdown label in [src/components/InstrumentRack.jsx](src/components/InstrumentRack.jsx#L47).
- **Add a new Preset (e.g., `Linear` amplitude scale or `Flat-Top` calibration):**
  Add an `else if (preset === '...')` branch inside `applyPreset` in [src/App.jsx](src/App.jsx#L157-L195) and a matching button in [src/components/TopBar.jsx](src/components/TopBar.jsx).
- **Fix `N_interp` mismatch between `App.jsx` and `StatusBar.jsx`:**
  Change `4096` to `8192` at [src/App.jsx](src/App.jsx#L274) (or update text in [src/components/StatusBar.jsx](src/components/StatusBar.jsx#L9) to `4096`).

---

## 8. Suggested 4-Day Study Plan

- **Day 1 — DSP Theory & Mental Math:** Review the 6 windows, convolution theorem, coherent vs non-coherent sampling, coherent gain, scalloping loss, and zero-padding vs resolution (Section 6A).
- **Day 2 — `dspEngine.js` Cold Walkthrough:** Trace `generateWindow`, `fftRadix2` (bit-reversal + butterfly), `bluesteinFFT` (algebraic identity + `% 2n` + symmetric `b` array), `computeSpectrum`, and `quantifyWindowMetrics` (parabolic + Flat-Top midpoint) without notes.
- **Day 3 — `App.jsx`, Components & Implementation Notes:** Trace state flow, `useMemo`, Web Audio mic pipeline, CSV/WAV upload, CSS theme/drawer, CI/CD workflow, and the 6 details in Section 5.
- **Day 4 — Dress Rehearsal (20 min):** Open the live app, walk through all 4 presets in order (`Coherent Lock` → `Half-Bin Leakage` → `Two-Tone Masking` → `8x Zero-Pad` → `All Windows (6x)` → `Export CSV`), and practice answering Section 6 questions aloud.
