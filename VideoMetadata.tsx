// ─── VideoMetadata — Deep video file inspector ───────────────────────────────
import { useState, useRef, useCallback } from 'react';
import {
  Film, Upload, Info, Clock, Layers, Volume2,
  Monitor, Zap, Shield, Trash2, Copy, Check,
  Link2, Search, Loader2, AlertCircle, FileText,
} from 'lucide-react';

const BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');

interface StreamInfo {
  index:            number;
  codec_type:       string;
  codec_name:       string;
  codec_long_name?: string;
  width?:           number;
  height?:          number;
  r_frame_rate?:    string;
  avg_frame_rate?:  string;
  bit_rate?:        string;
  sample_rate?:     string;
  channels?:        number;
  channel_layout?:  string;
  duration?:        string;
  tags?:            Record<string, string>;
}
interface FormatInfo {
  filename?:         string;
  nb_streams?:       number;
  format_name?:      string;
  format_long_name?: string;
  duration?:         string;
  size?:             string;
  bit_rate?:         string;
  tags?:             Record<string, string>;
}
interface ProbeResult { streams: StreamInfo[]; format: FormatInfo; }
interface LocalMeta {
  filename: string; filesize: number; filetype: string;
  duration: number; width: number; height: number; aspectRatio: string;
  audioTracks: { label: string; language: string }[];
  textTracks:  { label: string; language: string; kind: string }[];
  bitrate: number | null;
}

function fmtSize(b: number) {
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(2)} GB`;
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  if (b >= 1024)      return `${(b / 1024).toFixed(0)} KB`;
  return `${b} B`;
}
function fmtDuration(s: number | string) {
  const n = typeof s === 'string' ? parseFloat(s) : s;
  if (!n || isNaN(n)) return 'N/A';
  const h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), sec = (n % 60).toFixed(3);
  if (h > 0) return `${h}:${String(m).padStart(2,'0')}:${sec.padStart(6,'0')}`;
  return `${m}:${sec.padStart(6,'0')}`;
}
function fmtFps(r?: string): string | null {
  if (!r) return null;
  const [a, b] = r.split('/').map(Number);
  return b ? (a / b).toFixed(2) : null;
}
function gcd(a: number, b: number): number { return b === 0 ? a : gcd(b, a % b); }
function calcAspect(w: number, h: number) { const d = gcd(w, h); return `${w/d}:${h/d}`; }

function CopyRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center justify-between py-2 border-b border-gray-100 dark:border-gray-800 last:border-0 group">
      <span className="text-[10px] font-black uppercase tracking-widest text-gray-400 w-40 shrink-0">{label}</span>
      <div className="flex items-center gap-2 flex-1 justify-end min-w-0">
        <span className={`text-xs font-bold text-gray-800 dark:text-gray-200 text-right truncate ${mono ? 'font-mono' : ''}`}>{value}</span>
        <button onClick={() => { navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
          className="opacity-0 group-hover:opacity-100 transition-opacity p-1 text-gray-400 hover:text-gray-600 shrink-0">
          {copied ? <Check size={10} className="text-emerald-500" /> : <Copy size={10} />}
        </button>
      </div>
    </div>
  );
}

function StreamCard({ stream }: { stream: StreamInfo }) {
  const isVideo = stream.codec_type === 'video';
  const isAudio = stream.codec_type === 'audio';
  const isSub   = stream.codec_type === 'subtitle';
  const fps     = isVideo ? fmtFps(stream.avg_frame_rate || stream.r_frame_rate) : null;
  const lang    = stream.tags?.language || stream.tags?.LANGUAGE || '';
  const title   = stream.tags?.title    || stream.tags?.TITLE    || '';
  const border  = isVideo ? 'border-blue-200 dark:border-blue-800' : isAudio ? 'border-blue-200 dark:border-blue-800' : isSub ? 'border-emerald-200 dark:border-emerald-800' : 'border-gray-200 dark:border-gray-700';
  const bg      = isVideo ? 'bg-blue-50 dark:bg-blue-950/20'       : isAudio ? 'bg-blue-50 dark:bg-blue-950/20'       : isSub ? 'bg-emerald-50 dark:bg-emerald-950/20'       : 'bg-gray-50 dark:bg-gray-800/40';
  const lbl     = isVideo ? 'text-blue-600 dark:text-blue-400'     : isAudio ? 'text-blue-600 dark:text-blue-400'     : isSub ? 'text-emerald-600 dark:text-emerald-400'     : 'text-gray-500';
  const badge   = isVideo ? 'bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300' : isAudio ? 'bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300' : 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300';
  return (
    <div className={`p-3 rounded-xl border-2 ${border} ${bg}`}>
      <div className="flex items-center justify-between mb-1.5">
        <span className={`text-[10px] font-black uppercase tracking-widest ${lbl}`}>{stream.codec_type} #{stream.index}</span>
        <span className={`px-2 py-0.5 rounded-lg text-[10px] font-black uppercase ${badge}`}>{stream.codec_name}</span>
      </div>
      <div className="space-y-0.5 text-[11px] font-bold text-gray-600 dark:text-gray-400">
        {isVideo && stream.width && stream.height && <p>{stream.width}×{stream.height} · {calcAspect(stream.width, stream.height)}{fps ? ` · ${fps} fps` : ''}</p>}
        {isVideo && stream.bit_rate && <p>Bitrate: {Math.round(parseInt(stream.bit_rate) / 1000)} kbps</p>}
        {isAudio && stream.sample_rate && <p>{stream.sample_rate} Hz · {stream.channels}ch {stream.channel_layout || ''}</p>}
        {isAudio && stream.bit_rate && <p>Bitrate: {Math.round(parseInt(stream.bit_rate) / 1000)} kbps</p>}
        {lang  && <p>Language: {lang.toUpperCase()}</p>}
        {title && <p>Title: {title}</p>}
        {stream.codec_long_name && <p className="text-[10px] opacity-60 truncate">{stream.codec_long_name}</p>}
      </div>
    </div>
  );
}

export default function VideoMetadata() {
  const [mode,       setMode]       = useState<'file' | 'url'>('file');
  const [meta,       setMeta]       = useState<LocalMeta | null>(null);
  const [probe,      setProbe]      = useState<ProbeResult | null>(null);
  const [urlInput,   setUrlInput]   = useState('');
  const [isDragOver, setIsDragOver] = useState(false);
  const [loading,    setLoading]    = useState(false);
  const [error,      setError]      = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const analyzeFile = useCallback((file: File) => {
    setLoading(true); setMeta(null); setProbe(null); setError(null);
    const objUrl = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.src = objUrl;
    v.onloadedmetadata = () => {
      const duration = v.duration || 0, width = v.videoWidth || 0, height = v.videoHeight || 0;
      const audioTracks: { label: string; language: string }[] = [];
      const nat = (v as any).audioTracks;
      if (nat) for (let i = 0; i < nat.length; i++) audioTracks.push({ label: nat[i].label || `Track ${i+1}`, language: nat[i].language || '' });
      const textTracks: { label: string; language: string; kind: string }[] = [];
      for (let i = 0; i < v.textTracks.length; i++) { const t = v.textTracks[i]; textTracks.push({ label: t.label || `Track ${i+1}`, language: t.language || '', kind: t.kind }); }
      setMeta({ filename: file.name, filesize: file.size, filetype: file.type || 'video/*', duration, width, height,
        aspectRatio: width && height ? calcAspect(width, height) : 'N/A',
        audioTracks: audioTracks.length > 0 ? audioTracks : [{ label: 'Default', language: '' }],
        textTracks, bitrate: duration > 0 ? Math.round((file.size * 8) / duration / 1000) : null });
      URL.revokeObjectURL(objUrl); setLoading(false);
    };
    v.onerror = () => { URL.revokeObjectURL(objUrl); setLoading(false); setError('Could not read this file.'); };
  }, []);

  const analyzeUrl = useCallback(async () => {
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    setLoading(true); setMeta(null); setProbe(null); setError(null);
    try {
      const res = await fetch(`${BASE}/api/video/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: trimmed }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Probe failed');
      setProbe(data as ProbeResult);
    } catch (e: any) { setError(e.message); }
    finally { setLoading(false); }
  }, [urlInput]);

  const exportJson = () => {
    const data = probe || meta; if (!data) return;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `metadata_${Date.now()}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  const hasResult = !!(meta || probe);

  return (
    <div className="w-full max-w-3xl mx-auto space-y-5 animate-in fade-in slide-in-from-bottom-4 duration-500">

      {/* ── HERO INPUT CARD ── */}
      <div className={`bg-white dark:bg-gray-950 rounded-3xl border border-gray-200 dark:border-gray-800 shadow-xl overflow-hidden ${!hasResult ? 'mt-14' : ''}`}>

        {/* Top accent bar */}
        <div className="h-1 bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500" />

        <div className="p-6 sm:p-8 space-y-5">
          {/* Header */}
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-emerald-100 dark:bg-emerald-500/15 flex items-center justify-center">
              <Film size={20} className="text-emerald-600 dark:text-emerald-400" />
            </div>
            <div>
              <h2 className="text-gray-900 dark:text-white font-black text-xl leading-none">Video Metadata Inspector</h2>
              <p className="text-gray-400 text-[11px] font-semibold mt-1">Codec · Resolution · Bitrate · Tracks · 100% local</p>
            </div>
          </div>

          {/* Mode tabs */}
          <div className="flex gap-1 p-1 bg-gray-100 dark:bg-gray-800 rounded-xl">
            {([
              { id: 'file' as const, label: 'Local File', icon: Film },
              { id: 'url' as const, label: 'From URL (deep)', icon: Link2 },
            ]).map(({ id, label, icon: Icon }) => (
              <button key={id} onClick={() => { setMode(id); setMeta(null); setProbe(null); setError(null); }}
                className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-black transition-all ${
                  mode === id
                    ? 'bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-sm'
                    : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
                }`}>
                <Icon size={13} />{label}
              </button>
            ))}
          </div>

          {/* File drop zone */}
          {mode === 'file' && !hasResult && (
            <div
              onDragOver={e => { e.preventDefault(); setIsDragOver(true); }}
              onDragLeave={() => setIsDragOver(false)}
              onDrop={e => {
                e.preventDefault(); setIsDragOver(false);
                const f = Array.from(e.dataTransfer.files).find(f =>
                  f.type.startsWith('video/') || f.type.startsWith('audio/') ||
                  /\.(mp4|mkv|mov|avi|webm|flv|wmv|ts|m4v)$/i.test(f.name)
                );
                if (f) analyzeFile(f);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`group cursor-pointer border-2 border-dashed rounded-2xl p-10 flex flex-col items-center gap-4 transition-all ${
                isDragOver
                  ? 'border-emerald-400 bg-emerald-50 dark:bg-emerald-500/10'
                  : 'border-gray-200 dark:border-gray-700 hover:border-emerald-400 dark:hover:border-emerald-500 bg-gray-50 dark:bg-gray-900/50 hover:bg-emerald-50/50 dark:hover:bg-emerald-500/5'
              }`}
            >
              <input ref={fileInputRef} type="file" accept="video/*,audio/*" className="hidden"
                onChange={e => { if (e.target.files?.[0]) analyzeFile(e.target.files[0]); e.target.value = ''; }} />
              <div className={`w-16 h-16 rounded-2xl flex items-center justify-center transition-all group-hover:scale-105 ${
                isDragOver ? 'bg-emerald-100 dark:bg-emerald-500/20' : 'bg-white dark:bg-gray-800 shadow-lg'
              }`}>
                {loading
                  ? <Loader2 size={28} className="text-emerald-500 animate-spin" />
                  : <Film size={28} className={isDragOver ? 'text-emerald-500' : 'text-gray-400 group-hover:text-emerald-500 transition-colors'} />
                }
              </div>
              <div className="text-center space-y-1">
                <p className="text-base font-black text-gray-800 dark:text-gray-100">Drop a video file to inspect</p>
                <p className="text-sm text-gray-400">MP4 · MKV · MOV · AVI · WebM · TS · Any size · 100% local</p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {['Duration', 'Resolution', 'Bitrate', 'Audio Tracks', 'Subtitles', 'Aspect Ratio', 'File Size', 'MIME Type'].map(f => (
                  <span key={f} className="px-2.5 py-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-full text-[10px] font-bold text-gray-500 shadow-sm">{f}</span>
                ))}
              </div>
            </div>
          )}

          {/* URL probe mode */}
          {mode === 'url' && !hasResult && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 px-3 py-2 bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/20 rounded-xl">
                <Info size={12} className="text-emerald-500 shrink-0" />
                <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400">Deep analysis via ffprobe — resolves stream URL then inspects all codec/stream data</p>
              </div>
              <div className="flex gap-3">
                <div className="relative flex-1">
                  <div className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400"><Link2 size={15} /></div>
                  <input
                    type="url" value={urlInput}
                    onChange={e => setUrlInput(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && analyzeUrl()}
                    placeholder="Paste any video URL to deep-inspect…"
                    className="w-full pl-11 pr-4 py-4 bg-gray-50 dark:bg-gray-900 border-2 border-gray-200 dark:border-gray-700 rounded-2xl text-sm font-semibold text-gray-800 dark:text-gray-200 placeholder-gray-400 focus:outline-none focus:border-emerald-400 dark:focus:border-emerald-500 focus:bg-white dark:focus:bg-gray-900 transition-all"
                  />
                </div>
                <button
                  onClick={analyzeUrl}
                  disabled={!urlInput.trim() || loading}
                  className="flex items-center gap-2 px-7 py-4 bg-emerald-600 hover:bg-emerald-500 disabled:bg-gray-100 dark:disabled:bg-gray-800 disabled:text-gray-400 text-white rounded-2xl font-black text-sm transition-all shadow-lg shadow-emerald-500/25 disabled:shadow-none shrink-0"
                >
                  {loading ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />}
                  <span className="hidden sm:inline">{loading ? 'Probing…' : 'Probe'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Error */}
      {error && (
        <div className="flex items-start gap-3 px-4 py-3 bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-800 rounded-xl">
          <AlertCircle size={14} className="text-red-500 shrink-0 mt-0.5" />
          <p className="text-sm font-bold text-red-700 dark:text-red-400">{error}</p>
        </div>
      )}

      {/* Results */}
      {hasResult && (
        <div className="space-y-4 animate-in fade-in duration-300">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-900/30 flex items-center justify-center"><Film size={18} className="text-emerald-600" /></div>
              <div>
                <p className="font-black text-gray-900 dark:text-white text-sm truncate max-w-xs">{meta?.filename || probe?.format?.filename?.split('/').pop() || 'Video Analysis'}</p>
                <p className="text-[10px] text-gray-400 font-bold">{meta ? `${fmtSize(meta.filesize)} · ${meta.filetype}` : probe?.format?.format_long_name || probe?.format?.format_name || ''}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button onClick={exportJson} className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300 rounded-xl text-[11px] font-black transition-all"><FileText size={11} /> Export JSON</button>
              <button onClick={() => { setMeta(null); setProbe(null); setError(null); }} className="p-1.5 text-gray-400 hover:text-red-500 transition-colors rounded-xl hover:bg-red-50 dark:hover:bg-red-950/20"><Trash2 size={14} /></button>
            </div>
          </div>

          {meta && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {([
                { icon: Clock,   label: 'Duration',     value: fmtDuration(meta.duration),                                  color: 'blue'    },
                { icon: Monitor, label: 'Resolution',   value: meta.width ? `${meta.width}×${meta.height}` : 'Audio only', color: 'blue'  },
                { icon: Zap,     label: 'Est. Bitrate', value: meta.bitrate ? `${meta.bitrate} kbps` : 'N/A',              color: 'amber'   },
                { icon: Layers,  label: 'Aspect Ratio', value: meta.aspectRatio,                                            color: 'emerald' },
              ] as const).map(({ icon: Icon, label, value, color }) => (
                <div key={label} className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-200 dark:border-gray-800 p-4 text-center">
                  <div className={`w-8 h-8 rounded-xl bg-${color}-100 dark:bg-${color}-900/30 flex items-center justify-center mx-auto mb-2`}><Icon size={14} className={`text-${color}-600 dark:text-${color}-400`} /></div>
                  <p className="text-xs font-black text-gray-800 dark:text-gray-200">{value}</p>
                  <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest mt-0.5">{label}</p>
                </div>
              ))}
            </div>
          )}

          {probe?.format && (
            <div className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-200 dark:border-gray-800 shadow-sm overflow-hidden">
              <div className="px-5 py-3 border-b border-gray-100 dark:border-gray-800 flex items-center gap-2"><Info size={13} className="text-gray-400" /><span className="text-[10px] font-black uppercase tracking-widest text-gray-500">Container Format</span></div>
              <div className="px-5 py-1">
                {probe.format.format_long_name && <CopyRow label="Format"          value={probe.format.format_long_name} />}
                {probe.format.duration         && <CopyRow label="Duration"        value={fmtDuration(probe.format.duration)} mono />}
                {probe.format.size             && <CopyRow label="File Size"       value={fmtSize(parseInt(probe.format.size))} />}
                {probe.format.bit_rate         && <CopyRow label="Overall Bitrate" value={`${Math.round(parseInt(probe.format.bit_rate) / 1000)} kbps`} />}
                {probe.format.nb_streams !== undefined && <CopyRow label="Streams" value={String(probe.format.nb_streams)} />}
                {probe.format.tags?.title  && <CopyRow label="Title"  value={probe.format.tags.title} />}
                {probe.format.tags?.artist && <CopyRow label="Artist" value={probe.format.tags.artist} />}
                {probe.format.tags?.album  && <CopyRow label="Album"  value={probe.format.tags.album} />}
              </div>
            </div>
          )}

          {meta && (
            <div className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-200 dark:border-gray-800 shadow-sm overflow-hidden">
              <div className="px-5 py-3 border-b border-gray-100 dark:border-gray-800 flex items-center gap-2"><Info size={13} className="text-gray-400" /><span className="text-[10px] font-black uppercase tracking-widest text-gray-500">File Details</span></div>
              <div className="px-5 py-1">
                <CopyRow label="Filename"    value={meta.filename} />
                <CopyRow label="File Size"   value={fmtSize(meta.filesize)} />
                <CopyRow label="MIME Type"   value={meta.filetype} mono />
                <CopyRow label="Duration"    value={fmtDuration(meta.duration)} mono />
                {meta.width > 0 && <CopyRow label="Resolution"  value={`${meta.width} × ${meta.height} px`} />}
                {meta.width > 0 && <CopyRow label="Aspect Ratio" value={meta.aspectRatio} />}
                {meta.bitrate  && <CopyRow label="Est. Bitrate" value={`${meta.bitrate} kbps`} />}
              </div>
            </div>
          )}

          {probe?.streams && probe.streams.length > 0 && (
            <div className="space-y-2">
              <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 px-1">Streams ({probe.streams.length})</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {probe.streams.map(s => <StreamCard key={s.index} stream={s} />)}
              </div>
            </div>
          )}

          {meta && meta.audioTracks.length > 0 && (
            <div className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-200 dark:border-gray-800 shadow-sm overflow-hidden">
              <div className="px-5 py-3 border-b border-gray-100 dark:border-gray-800 flex items-center gap-2"><Volume2 size={13} className="text-gray-400" /><span className="text-[10px] font-black uppercase tracking-widest text-gray-500">Audio Tracks ({meta.audioTracks.length})</span></div>
              <div className="p-4 flex flex-wrap gap-2">
                {meta.audioTracks.map((t, i) => (
                  <div key={i} className="px-3 py-2 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800 rounded-xl">
                    <p className="text-xs font-black text-blue-700 dark:text-blue-400">{t.label}</p>
                    {t.language && <p className="text-[10px] text-blue-500 font-bold">{t.language}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}

          {meta && meta.textTracks.length > 0 && (
            <div className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-200 dark:border-gray-800 shadow-sm overflow-hidden">
              <div className="px-5 py-3 border-b border-gray-100 dark:border-gray-800 flex items-center gap-2"><Layers size={13} className="text-gray-400" /><span className="text-[10px] font-black uppercase tracking-widest text-gray-500">Subtitle Tracks ({meta.textTracks.length})</span></div>
              <div className="p-4 flex flex-wrap gap-2">
                {meta.textTracks.map((t, i) => (
                  <div key={i} className="px-3 py-2 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800 rounded-xl">
                    <p className="text-xs font-black text-blue-700 dark:text-blue-400">{t.label} <span className="opacity-60">({t.kind})</span></p>
                    {t.language && <p className="text-[10px] text-blue-500 font-bold">{t.language}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}

          <button onClick={() => { setMeta(null); setProbe(null); setError(null); if (mode === 'file') fileInputRef.current?.click(); }}
            className="w-full flex items-center justify-center gap-2 py-3 border-2 border-dashed border-gray-200 dark:border-gray-700 hover:border-emerald-400 text-gray-500 hover:text-emerald-600 rounded-2xl font-black text-sm transition-all">
            <Upload size={14} /> Analyze Another
          </button>
          <input ref={fileInputRef} type="file" accept="video/*,audio/*" className="hidden" onChange={e => { if (e.target.files?.[0]) analyzeFile(e.target.files[0]); e.target.value = ''; }} />
        </div>
      )}

      <div className="flex items-center justify-center gap-2 opacity-40 hover:opacity-100 transition-opacity pb-2">
        <Shield size={11} className="text-emerald-500" />
        <span className="text-[10px] font-black uppercase tracking-widest text-gray-500">Local files: 100% private · URL mode: ffprobe deep analysis</span>
      </div>
    </div>
  );
}