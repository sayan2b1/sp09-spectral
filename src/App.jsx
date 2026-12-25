// src/App.jsx
import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
    WINDOW_SPECS,
    WINDOW_TYPES,
    generateSignal,
    parseSignalCSV,
    computeSpectrum,
    quantifyWindowMetrics
} from './dspEngine';
import TopBar from './components/TopBar';
import TelemetryBar from './components/TelemetryBar';
import InstrumentRack from './components/InstrumentRack';
import SpectrumChart from './components/SpectrumChart';
import TimeDomainChart from './components/TimeDomainChart';
import MetricsTable from './components/MetricsTable';
import StatusBar from './components/StatusBar';

export default function App() {
    // Theme state (Dark default, persists in localStorage)
    const [theme, setTheme] = useState(() => {
        const saved = localStorage.getItem('sp09_theme');
        if (saved === 'light' || saved === 'dark') return saved;
        return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    });

    // Sidebar drawer state: on mobile touch / portrait, start closed for 100% chart width
    const [isSidebarOpen, setIsSidebarOpen] = useState(() => {
        if (typeof window !== 'undefined') {
            const isTouch = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
            const isPortrait = window.innerHeight > window.innerWidth;
            if (isTouch || isPortrait || window.innerWidth < 1024) {
                return false;
            }
            return true;
        }
        return true;
    });

    const [activePreset, setActivePreset] = useState('leakage'); // 'coherent' | 'leakage' | 'twotone' | 'zeropad' | null

    // DSP Parameters (matching & extending Ahmad's SPEC-01)
    const [signalType, setSignalType] = useState('sine');
    const [f0, setF0] = useState(50.0);
    const [fs, setFs] = useState(1000);
    const [duration, setDuration] = useState(0.21); // 0.21 sec -> N = 210 samples
    const [primaryWindow, setPrimaryWindow] = useState('Hann');
    const [compareWindow, setCompareWindow] = useState('Rectangular');
    const [overlayMode, setOverlayMode] = useState('ch1_ch2'); // 'ch1_ch2' | 'all_windows'
    const [selectedWindows, setSelectedWindows] = useState(['Rectangular', 'Hann', 'Hamming', 'Blackman']);
    const [zeroPadFactor, setZeroPadFactor] = useState(1);
    const [magScale, setMagScale] = useState('db'); // 'db' | 'linear'

    // Audio / File / Live Mic input
    const [customSamples, setCustomSamples] = useState(null);
    const [customFileName, setCustomFileName] = useState('');
    const [customFs, setCustomFs] = useState(null);
    const [csvChannels, setCsvChannels] = useState(null);
    const [selectedChannelIdx, setSelectedChannelIdx] = useState(0);
    const [removeDc, setRemoveDc] = useState(true);
    const [importError, setImportError] = useState('');
    const [isMicActive, setIsMicActive] = useState(false);

    const micIntervalRef = useRef(null);
    const audioCtxRef = useRef(null);

    // Sync theme to root DOM
    useEffect(() => {
        document.documentElement.setAttribute('data-theme', theme);
        localStorage.setItem('sp09_theme', theme);
        const metaTheme = document.querySelector('meta[name="theme-color"]');
        if (metaTheme) {
            metaTheme.setAttribute('content', theme === 'light' ? '#f1f5f9' : '#090d16');
        }
    }, [theme]);

    const toggleTheme = () => {
        setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
    };

    const toggleSidebar = () => {
        setIsSidebarOpen((prev) => !prev);
    };

    const toggleWindow = (wType) => {
        setActivePreset(null);
        setSelectedWindows((prev) =>
            prev.includes(wType) ? prev.filter((item) => item !== wType) : [...prev, wType]
        );
    };

    // Live Microphone Stream
    const toggleMicrophone = async () => {
        if (isMicActive) {
            clearInterval(micIntervalRef.current);
            if (audioCtxRef.current) audioCtxRef.current.close();
            setIsMicActive(false);
            setSignalType('sine');
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            audioCtxRef.current = audioCtx;
            const source = audioCtx.createMediaStreamSource(stream);
            const analyser = audioCtx.createAnalyser();
            analyser.fftSize = 512;
            source.connect(analyser);

            const buffer = new Float32Array(analyser.fftSize);
            setFs(audioCtx.sampleRate);
            setDuration(buffer.length / audioCtx.sampleRate);
            setSignalType('custom');
            setActivePreset(null);
            setIsMicActive(true);

            micIntervalRef.current = setInterval(() => {
                analyser.getFloatTimeDomainData(buffer);
                setCustomSamples(Array.from(buffer));
            }, 80);
        } catch (err) {
            alert('Microphone permission denied or unavailable on this device/browser.');
        }
    };

    useEffect(() => {
        return () => {
            if (micIntervalRef.current) clearInterval(micIntervalRef.current);
        };
    }, []);

    // File Upload (.wav / .mp3 / .csv / .tsv / .txt — including PixelPulse2 multi-column exports)
    const handleFileUpload = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setImportError('');
        setCustomFileName(file.name);

        const lowerName = file.name.toLowerCase();
        const isTextData = lowerName.endsWith('.csv') || lowerName.endsWith('.tsv') || lowerName.endsWith('.txt');

        try {
            if (isTextData) {
                const rawBuf = await file.arrayBuffer();
                const bytes = new Uint8Array(rawBuf);
                let encoding = 'utf-8';
                if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
                    encoding = 'utf-16le';
                } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
                    encoding = 'utf-16be';
                }
                const text = new TextDecoder(encoding).decode(rawBuf);
                const parsed = parseSignalCSV(text);
                if (!parsed.channels.length) {
                    setImportError('No numeric signal columns found in this file.');
                    return;
                }

                const chosen = parsed.channels[parsed.defaultChannelIdx];
                const nextFs = parsed.detectedFs || fs;
                const cappedSamples = chosen.samples.slice(0, 16384);

                setCsvChannels(parsed.channels.map((ch) => ({
                    name: ch.name,
                    samples: ch.samples.slice(0, 16384)
                })));
                setSelectedChannelIdx(parsed.defaultChannelIdx);
                setCustomSamples(cappedSamples);
                setCustomFs(nextFs);
                setFs(nextFs);
                setDuration(cappedSamples.length / nextFs);
                setRemoveDc(true);
                setSignalType('custom');
                setActivePreset(null);
            } else {
                const arrayBuffer = await file.arrayBuffer();
                const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
                try {
                    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
                    const channelData = audioBuffer.getChannelData(0);
                    const numSamples = Math.min(1024, channelData.length);
                    const startOffset = Math.min(1000, Math.floor(channelData.length / 4));
                    const samples = Array.from(channelData.slice(startOffset, startOffset + numSamples));

                    setCsvChannels(null);
                    setSelectedChannelIdx(0);
                    setCustomSamples(samples);
                    setCustomFs(audioCtx.sampleRate);
                    setFs(audioCtx.sampleRate);
                    setDuration(numSamples / audioCtx.sampleRate);
                    setRemoveDc(true);
                    setSignalType('custom');
                    setActivePreset(null);
                } finally {
                    audioCtx.close().catch(() => {});
                }
            }
        } catch (err) {
            setImportError(`Could not parse "${file.name}". Please upload a valid CSV, TXT, WAV, or MP3 file.`);
        } finally {
            // Allow re-uploading the same filename after fixing or switching
            e.target.value = '';
        }
    };

    const handleSelectChannel = (idx) => {
        if (!csvChannels || !csvChannels[idx]) return;
        const nextSamples = csvChannels[idx].samples;
        setSelectedChannelIdx(idx);
        setCustomSamples(nextSamples);
        setDuration(nextSamples.length / fs);
        setActivePreset(null);
    };

    const restoreCustomData = () => {
        if (!customSamples || customSamples.length === 0) return;
        const targetFs = customFs || fs;
        setFs(targetFs);
        setDuration(customSamples.length / targetFs);
        setSignalType('custom');
        setActivePreset(null);
    };

    const exitCustomData = () => {
        setSignalType('sine');
        setFs(1000);
        setF0(50.0);
        setDuration(0.21);
        setPrimaryWindow('Hann');
        setCompareWindow('Rectangular');
        setOverlayMode('ch1_ch2');
        setZeroPadFactor(1);
        setMagScale('db');
        setActivePreset('leakage');
    };

    // Reference Setups: when viewing an imported CSV/audio file, keep the file loaded
    // and only apply the preset's windowing / overlay / zero-pad settings so users can analyze it.
    const applyPreset = (preset) => {
        const keepCustomData = !isMicActive && signalType === 'custom' && customSamples && customSamples.length > 0;
        if (isMicActive) toggleMicrophone();
        setActivePreset(preset);

        if (!keepCustomData) {
            setFs(1000);
        }

        if (preset === 'coherent') {
            if (!keepCustomData) {
                setSignalType('sine');
                setF0(50.0);
                setDuration(0.20); // 200 samples -> exactly 10.000 cycles
            }
            setPrimaryWindow('Rectangular');
            setCompareWindow('none');
            setOverlayMode('ch1_ch2');
            setZeroPadFactor(1);
            setMagScale('db');
        } else if (preset === 'leakage') {
            if (!keepCustomData) {
                setSignalType('sine');
                setF0(50.0);
                setDuration(0.21); // 210 samples -> exactly 10.500 cycles (half-bin leakage)
            }
            setPrimaryWindow('Hann');
            setCompareWindow('Rectangular');
            setOverlayMode('ch1_ch2');
            setZeroPadFactor(1);
            setMagScale('db');
        } else if (preset === 'twotone') {
            if (!keepCustomData) {
                setSignalType('two_tone');
                setF0(50.0);
                setDuration(0.21);
            }
            setPrimaryWindow('Blackman');
            setCompareWindow('Rectangular');
            setOverlayMode('ch1_ch2');
            setZeroPadFactor(2);
            setMagScale('db');
        } else if (preset === 'zeropad') {
            if (!keepCustomData) {
                setSignalType('sine');
                setF0(50.0);
                setDuration(0.15); // 150 samples -> 7.5 cycles
            }
            setPrimaryWindow('Rectangular');
            setCompareWindow('Hann');
            setOverlayMode('ch1_ch2');
            setZeroPadFactor(8);
            setMagScale('db');
        }
    };

    // Manual setters that unlatch activePreset when user customizes parameters
    const onSetF0 = (val) => { setF0(val); setActivePreset(null); };
    const onSetDuration = (val) => { setDuration(val); setActivePreset(null); };
    const onSetFs = (val) => {
        setFs(val);
        // Keep N locked to the imported capture length when user updates fs for a custom file
        if (signalType === 'custom' && customSamples && customSamples.length > 0) {
            setCustomFs(val);
            setDuration(customSamples.length / val);
        }
        setActivePreset(null);
    };
    const onSetSignalType = (val) => {
        if (val === 'custom' && customSamples && customSamples.length > 0) {
            restoreCustomData();
            return;
        }
        setSignalType(val);
        setActivePreset(null);
    };
    const onSetPrimaryWindow = (val) => { setPrimaryWindow(val); setActivePreset(null); };
    const onSetCompareWindow = (val) => { setCompareWindow(val); setActivePreset(null); };
    const onSetZeroPadFactor = (val) => { setZeroPadFactor(val); setActivePreset(null); };
    const onSetOverlayMode = (val) => { setOverlayMode(val); setActivePreset(null); };

    // Exact Sample count N (clamped to safe upper bound to prevent browser OOM)
    const N = Math.min(16384, Math.max(16, Math.round(fs * duration)));
    const actualT = N / fs;
    const cycles = f0 * actualT;
    const isCoherent = Math.abs(cycles - Math.round(cycles)) < 1e-4;

    // Core DSP computation
    const { timeData, spectrumData, metricsList, ch1Psll, leakedPowerRatio, nFFT } = useMemo(() => {
        const rawX = generateSignal(signalType, N, fs, f0, 250, 0.025, customSamples);
        let x = rawX;
        if (signalType === 'custom' && removeDc && rawX.length > 0) {
            let mean = 0;
            for (let i = 0; i < rawX.length; i++) mean += rawX[i];
            mean /= rawX.length;
            x = new Float64Array(rawX.length);
            for (let i = 0; i < rawX.length; i++) x[i] = rawX[i] - mean;
        }

        // Guard zero-padding on very large custom captures so nFFT stays responsive (presets N<=210 untouched)
        const effectiveZeroPad = Math.max(1, Math.min(zeroPadFactor, Math.floor(32768 / N)));

        // 1. Primary CH1 Spectrum
        const ch1 = computeSpectrum(x, primaryWindow, fs, effectiveZeroPad);

        // 2. Reference CH2 Spectrum
        const ch2 = (compareWindow !== 'none' && compareWindow !== primaryWindow)
            ? computeSpectrum(x, compareWindow, fs, effectiveZeroPad)
            : null;

        // 3. Multi-Window spectra (if all_windows mode)
        const multiSpectra = {};
        if (overlayMode === 'all_windows') {
            selectedWindows.forEach((w) => {
                multiSpectra[w] = computeSpectrum(x, w, fs, effectiveZeroPad);
            });
        }

        // Time Domain Trace data (x[n], envelope w[n], windowed signal y[n])
        const tData = [];
        const step = N > 512 ? Math.ceil(N / 512) : 1;
        for (let n = 0; n < N; n += step) {
            tData.push({
                sample: n,
                time: Number((n / fs).toFixed(5)),
                raw: Number(x[n].toFixed(4)),
                envelope: Number(ch1.w[n].toFixed(4)),
                windowed: Number(ch1.y[n].toFixed(4))
            });
        }

        // Frequency Domain Spectrum data (peak-preserving bucket decimation when > 1024 bins)
        const isDb = magScale === 'db';
        const numBins = ch1.freqs.length;
        const sData = [];
        const freqStep = numBins > 1024 ? Math.ceil(numBins / 1024) : 1;

        for (let start = 0; start < numBins; start += freqStep) {
            let k = start;
            if (freqStep > 1) {
                const end = Math.min(numBins, start + freqStep);
                let bestMag = -1;
                for (let j = start; j < end; j++) {
                    if (ch1.magLinear[j] > bestMag) {
                        bestMag = ch1.magLinear[j];
                        k = j;
                    }
                }
            }

            const freq = Number(ch1.freqs[k].toFixed(1));
            const point = {
                freq,
                CH1: Number((isDb ? ch1.magDb[k] : ch1.magLinear[k]).toFixed(2))
            };

            if (ch2) {
                point.CH2 = Number((isDb ? ch2.magDb[k] : ch2.magLinear[k]).toFixed(2));
            }

            if (overlayMode === 'all_windows') {
                selectedWindows.forEach((w) => {
                    if (multiSpectra[w]) {
                        point[w] = Number((isDb ? multiSpectra[w].magDb[k] : multiSpectra[w].magLinear[k]).toFixed(2));
                    }
                });
            }

            sData.push(point);
        }

        // Benchmark quantification metrics across all windows (adaptive zero-pad for huge uploads)
        const benchPad = N > 4096 ? 1 : (N > 1024 ? 2 : 4);
        const mList = WINDOW_TYPES.map((wType) => {
            const spec = computeSpectrum(x, wType, fs, benchPad);
            const m = quantifyWindowMetrics(wType, N, fs, spec.magDb, 4096);
            m.leakedPowerRatio = spec.leakedPowerRatio;
            return m;
        });

        return {
            timeData: tData,
            spectrumData: sData,
            metricsList: mList,
            ch1Psll: ch1.spec.psll,
            leakedPowerRatio: ch1.leakedPowerRatio,
            nFFT: ch1.nFFT
        };
    }, [signalType, N, fs, f0, duration, primaryWindow, compareWindow, overlayMode, selectedWindows, zeroPadFactor, magScale, customSamples, removeDc]);

    // Export CSV
    const exportMetricsCSV = () => {
        const headers = ['Window,Theoretical_PSLL,3dB_Width_Hz,3dB_Width_Bins,Null_Width_Hz,Null_Width_Bins,Measured_PSL_dB,Leaked_Power_Ratio_Pct,Detected_Peak_Hz'];
        const rows = metricsList.map(
            (m) => `${m.windowType},${WINDOW_SPECS[m.windowType]?.psll || '--'},${m.width3dB_Hz},${m.width3dB_Bins},${m.nullWidth_Hz},${m.nullWidth_Bins},${m.peakSideLobe_dB},${m.leakedPowerRatio?.toFixed(2) || '0.00'},${m.detectedFreqHz}`
        );
        const blob = new Blob([headers.concat(rows).join('\n')], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `SPEC01_Spectral_Leakage_N${N}_T${duration.toFixed(3)}s.csv`;
        a.click();
    };

    const binSpacing = (fs / N).toFixed(2);

    return (
        <div className="app-shell">
            <TopBar
                applyPreset={applyPreset}
                activePreset={activePreset}
                isMicActive={isMicActive}
                toggleMicrophone={toggleMicrophone}
                exportMetricsCSV={exportMetricsCSV}
                theme={theme}
                toggleTheme={toggleTheme}
                isSidebarOpen={isSidebarOpen}
                toggleSidebar={toggleSidebar}
            />

            {/* Swiss Lab-Bench Telemetry Strip */}
            <TelemetryBar
                N={N}
                nFFT={nFFT}
                cycles={cycles}
                isCoherent={isCoherent}
                ch1Psll={ch1Psll}
                leakedPowerRatio={leakedPowerRatio}
            />

            <div className="workspace">
                {/* Mobile backdrop to dismiss sidebar drawer */}
                {isSidebarOpen && (
                    <div className="sidebar-backdrop" onClick={() => setIsSidebarOpen(false)} />
                )}

                <InstrumentRack
                    isSidebarOpen={isSidebarOpen}
                    toggleSidebar={toggleSidebar}
                    signalType={signalType}
                    setSignalType={onSetSignalType}
                    f0={f0}
                    setF0={onSetF0}
                    fs={fs}
                    setFs={onSetFs}
                    duration={duration}
                    setDuration={onSetDuration}
                    N={N}
                    primaryWindow={primaryWindow}
                    setPrimaryWindow={onSetPrimaryWindow}
                    compareWindow={compareWindow}
                    setCompareWindow={onSetCompareWindow}
                    zeroPadFactor={zeroPadFactor}
                    setZeroPadFactor={onSetZeroPadFactor}
                    magScale={magScale}
                    setMagScale={setMagScale}
                    selectedWindows={selectedWindows}
                    toggleWindow={toggleWindow}
                    overlayMode={overlayMode}
                    setOverlayMode={onSetOverlayMode}
                    customFileName={customFileName}
                    hasCustomSamples={Boolean(customSamples && customSamples.length > 0)}
                    handleFileUpload={handleFileUpload}
                    restoreCustomData={restoreCustomData}
                    exitCustomData={exitCustomData}
                    csvChannels={csvChannels}
                    selectedChannelIdx={selectedChannelIdx}
                    handleSelectChannel={handleSelectChannel}
                    removeDc={removeDc}
                    setRemoveDc={setRemoveDc}
                    importError={importError}
                />

                <main className="viewport">
                    <div className="viewport-content">
                        {signalType === 'custom' && customFileName && !isMicActive && (
                            <div
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 12,
                                    flexWrap: 'wrap',
                                    padding: '8px 12px',
                                    background: 'var(--accent-soft)',
                                    border: '1px solid var(--accent)',
                                    borderRadius: 6,
                                    fontSize: '0.80rem',
                                    color: 'var(--text-main)'
                                }}
                            >
                                <span>
                                    Analyzing file: <strong>{customFileName}</strong>
                                    {csvChannels && csvChannels[selectedChannelIdx] ? ` · ${csvChannels[selectedChannelIdx].name}` : ''}
                                    {` · ${N} pts @ ${fs} Hz`}
                                    <span style={{ color: 'var(--text-muted)', marginLeft: 6 }}>
                                        (Presets switch window &amp; FFT settings)
                                    </span>
                                </span>
                                <button
                                    type="button"
                                    className="btn"
                                    style={{ minHeight: 26, padding: '2px 8px', fontSize: '0.74rem' }}
                                    onClick={exitCustomData}
                                >
                                    ✕ Exit File
                                </button>
                            </div>
                        )}

                        {/* TRACE A: Time Domain Windowing */}
                        <TimeDomainChart
                            timeData={timeData}
                            primaryWindow={primaryWindow}
                            theme={theme}
                        />

                        {/* TRACE B: Frequency Domain Spectrum */}
                        <SpectrumChart
                            spectrumData={spectrumData}
                            overlayMode={overlayMode}
                            primaryWindow={primaryWindow}
                            compareWindow={compareWindow}
                            selectedWindows={selectedWindows}
                            fs={fs}
                            magScale={magScale}
                            theme={theme}
                        />

                        {/* BENCHMARK TABLE: Real-Time Quantified Window Metrics */}
                        <MetricsTable
                            metricsList={metricsList}
                            N={N}
                            binSpacing={binSpacing}
                            theme={theme}
                        />
                    </div>
                </main>
            </div>

            <StatusBar
                isMicActive={isMicActive}
                binSpacing={binSpacing}
            />
        </div>
    );
}
