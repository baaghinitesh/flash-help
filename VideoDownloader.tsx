// ─── Video Downloader — Enterprise Grade ─────────────────────────────────────
import { useState, useCallback, useEffect, useRef } from 'react';
import {
  Download, Link2, Search, Clock, Eye, User, Calendar,
  AlertCircle, Check, Loader2, Shield, X, ChevronDown, ChevronUp,
  Subtitles, Scissors, Info, Heart, List, Film, Globe,
  CheckSquare, Square, Play, Music, FileAudio,
} from 'lucide-react';
import {
  fetchVideoInfo, fetchPlaylist, downloadVideo, downloadSubtitles, downloadClip, downloadAudio, BASE,
  formatDuration, formatViews, formatFilesize, formatUploadDate, checkHealth,
  type VideoInfo, type VideoFormat, type SubtitleTrack, type PlaylistEntry,
  type AudioFormat, type AudioQuality, AUDIO_FORMATS, AUDIO_QUALITIES,
} from './api';

// ── Constants ─────────────────────────────────────────────────────────────────
const SUPPORTED_SITES = [
  'YouTube', 'Twitter / X', 'Instagram', 'TikTok', 'Vimeo', 'Facebook',
  'Reddit', 'Twitch', 'Dailymotion', 'Bilibili', 'Rumble', 'SoundCloud',
  'Pinterest', 'LinkedIn', 'Bandcamp', 'Mixcloud', 'Odysee', '1000+ more',
];

type Mode = 'single' | 'playlist';
type Tab  = 'video' | 'audio' | 'clip' | 'subtitles';

// ── Download queue item ───────────────────────────────────────────────────────
interface QueueItem {
  id:       string;
  title:    string;
  url:      string;
  quality:  string;
  status:   'pending' | 'downloading' | 'done' | 'error';
  error?:   string;
  filename?: string;
}

// ── Sub-components ────────────────────────────────────────────────────────────

function fmtSec(s: number): string {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  if (h > 0) return `${h}:${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`;
  return `${m}:${String(sec).padStart(2,'0')}`;
}

function QualityGrid({ formats, selected, onSelect }: {
  formats: VideoFormat[];
  selected: string;
  onSelect: (q: string) => void;
}) {
  return (
    <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 gap-2">
      {formats.map(fmt => {
        const key = fmt.formatId;
        const isSelected = selected === key;
        const label = fmt.height ? `${fmt.height}p` : fmt.quality || 'Best';
        const badge = fmt.height === 2160 ? '4K' : fmt.height === 1440 ? '2K' : fmt.height === 1080 ? 'FHD' : fmt.height === 720 ? 'HD' : fmt.height ? `${fmt.height}` : '★';

        return (
          <button
            key={fmt.formatId}
            onClick={() => onSelect(key)}
            className={`relative flex flex-col items-center justify-center p-3 rounded-xl border-2 text-center transition-all ${
              isSelected
                ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 shadow-md shadow-blue-500/10'
                : 'border-gray-200 dark:border-gray-700 hover:border-blue-300 dark:hover:border-blue-700 hover:bg-gray-50 dark:hover:bg-gray-800/50'
            }`}
          >
            {isSelected && (
              <div className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-blue-500 flex items-center justify-center">
                <Check size={9} className="text-white" />
              </div>
            )}
            <span className={`text-xs font-black ${isSelected ? 'text-blue-700 dark:text-blue-300' : 'text-gray-800 dark:text-gray-200'}`}>
              {label}
            </span>
            <span className={`text-[9px] font-bold mt-0.5 ${isSelected ? 'text-blue-500' : 'text-gray-400'}`}>
              {badge}
            </span>
            {fmt.fps && fmt.fps !== 25 && fmt.fps !== 30 && (
              <span className="text-[9px] text-gray-400 font-bold">{fmt.fps}fps</span>
            )}
            {fmt.filesize ? (
              <span className={`text-[9px] font-black mt-0.5 ${isSelected ? 'text-blue-500' : 'text-emerald-500'}`}>
                ~{formatFilesize(fmt.filesize)}
              </span>
            ) : (
              <span className="text-[9px] text-gray-300 dark:text-gray-600 font-bold mt-0.5">—</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

interface TimeParts {
  h: number;
  m: number;
  s: number;
  ms: number;
}

const secondsToParts = (totalSecs: number): TimeParts => {
  if (isNaN(totalSecs) || totalSecs < 0) return { h: 0, m: 0, s: 0, ms: 0 };
  const h = Math.floor(totalSecs / 3600);
  const m = Math.floor((totalSecs % 3600) / 60);
  const s = Math.floor(totalSecs % 60);
  const ms = Math.round((totalSecs % 1) * 1000);
  return { h, m, s, ms };
};

const partsToSeconds = (parts: TimeParts): number => {
  return parts.h * 3600 + parts.m * 60 + parts.s + parts.ms / 1000;
};

const formatParts = (parts: TimeParts): string => {
  const pad = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${pad(parts.h)}:${pad(parts.m)}:${pad(parts.s)}.${pad(parts.ms, 3)}`;
};

function getYouTubeId(url: string) {
  if (!url) return null;
  const regExp = /^.*(youtu.be\/|v\/|u\/\w\/|embed\/|watch\?v=|\&v=)([^#\&\?]*).*/;
  const match = url.match(regExp);
  return (match && match[2].length === 11) ? match[2] : null;
}

function VideoCard({ info, quality, onQualityChange, onDownload, busy }: {
  info: VideoInfo;
  quality: string;
  onQualityChange: (q: string) => void;
  onDownload: () => void;
  busy: boolean;
}) {
  const [showDesc, setShowDesc] = useState(false);
  const [tab, setTab] = useState<Tab>('video');
  const [clipStart, setClipStart] = useState('0');
  const [clipEnd, setClipEnd] = useState('');
  const [subLang, setSubLang] = useState(info.subtitles?.[0]?.lang || 'en');
  const [subFormat, setSubFormat] = useState('srt');
  const [clipBusy, setClipBusy] = useState(false);
  const [subBusy, setSubBusy] = useState(false);
  const [clipDone, setClipDone] = useState('');
  const [subDone, setSubDone] = useState('');
  const [clipErr, setClipErr] = useState('');
  const [subErr, setSubErr] = useState('');
  const [playPreview, setPlayPreview] = useState(false);

  const [audioFormat, setAudioFormat] = useState<AudioFormat>('mp3');
  const [audioQuality, setAudioQuality] = useState<AudioQuality>('256');
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioDone, setAudioDone] = useState('');
  const [audioErr, setAudioErr] = useState('');

  const handleAudioExtract = async () => {
    setAudioBusy(true); setAudioErr(''); setAudioDone('');
    try {
      const { filename, isCobalt } = await downloadAudio(info.webpage, audioFormat, audioQuality);
      if (isCobalt === false) {
        setAudioDone(`✓ Direct stream opened in a new tab: ${filename}. Right-click and choose "Save As..." to download.`);
      } else {
        setAudioDone(`✓ Download started: ${filename}`);
      }
    } catch (e: any) {
      setAudioErr(e.message);
    } finally {
      setAudioBusy(false);
    }
  };

  const startParts = secondsToParts(parseFloat(clipStart) || 0);
  const endParts = secondsToParts(clipEnd !== '' ? parseFloat(clipEnd) : (info?.duration || 0));

  const handleStartPartChange = (field: keyof TimeParts, value: string) => {
    const val = parseInt(value) || 0;
    const current = secondsToParts(parseFloat(clipStart) || 0);
    current[field] = val;
    setClipStart(String(partsToSeconds(current)));
  };

  const handleEndPartChange = (field: keyof TimeParts, value: string) => {
    const val = parseInt(value) || 0;
    const current = secondsToParts(clipEnd !== '' ? parseFloat(clipEnd) : (info?.duration || 0));
    current[field] = val;
    setClipEnd(String(partsToSeconds(current)));
  };

  const handleClip = async () => {
    const start = parseFloat(clipStart) || 0;
    const end   = clipEnd ? parseFloat(clipEnd) : null;
    if (end !== null && end <= start) { setClipErr('End must be after start'); return; }
    setClipBusy(true); setClipErr(''); setClipDone('');
    try {
      const { blob, filename } = await downloadClip(info.webpage, start, end, quality);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); document.body.removeChild(a); }, 15000);
      setClipDone(filename);
    } catch (e: any) {
      setClipErr(e.message);
    } finally {
      setClipBusy(false);
    }
  };

  const handleSubs = async () => {
    setSubBusy(true); setSubErr(''); setSubDone('');
    try {
      const { text, filename } = await downloadSubtitles(info.webpage, subLang, subFormat);
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      setSubDone(filename);
    } catch (e: any) { setSubErr(e.message); }
    finally { setSubBusy(false); }
  };

  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-200 dark:border-gray-800 shadow-sm overflow-hidden">
      {/* Thumbnail or Interactive Video Preview */}
      {info.thumbnail && (
        <div className="relative bg-black overflow-hidden group" style={{ minHeight: '200px', maxHeight: '280px' }}>
          {playPreview && (info.playUrl || getYouTubeId(info.webpage)) ? (
            <div className="relative w-full aspect-video bg-black" style={{ minHeight: '200px', maxHeight: '280px' }}>
              {info.playUrl ? (
                <video
                  src={info.playUrl}
                  controls
                  autoPlay
                  crossOrigin="anonymous"
                  className="w-full h-full"
                  style={{ minHeight: '200px', maxHeight: '280px' }}
                />
              ) : (
                <iframe
                  src={`https://www.youtube.com/embed/${getYouTubeId(info.webpage)}?autoplay=1`}
                  title={info.title}
                  frameBorder="0"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                  allowFullScreen
                  className="w-full h-full"
                  style={{ minHeight: '200px', maxHeight: '280px' }}
                />
              )}
              <button
                onClick={() => setPlayPreview(false)}
                className="absolute top-3 right-3 p-1.5 bg-black/80 hover:bg-black text-white rounded-lg backdrop-blur-sm transition-colors z-10"
              >
                <X size={14} />
              </button>
            </div>
          ) : (
            <div className="relative cursor-pointer" onClick={() => (info.playUrl || getYouTubeId(info.webpage)) && setPlayPreview(true)}>
              <img src={info.thumbnail} alt={info.title} className="w-full object-cover transition-transform duration-500 group-hover:scale-105" style={{ minHeight: '200px', maxHeight: '280px' }} />
              <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-black/10" />
              
              {/* Premium play overlay button */}
              {(info.playUrl || getYouTubeId(info.webpage)) && (
                <div className="absolute inset-0 flex items-center justify-center opacity-85 group-hover:opacity-100 transition-all duration-300">
                  <div className="w-14 h-14 rounded-full bg-blue-600/90 text-white flex items-center justify-center shadow-lg shadow-blue-500/30 transform group-hover:scale-110 transition-transform duration-300">
                    <Play size={20} className="fill-white ml-1" />
                  </div>
                </div>
              )}

              {info.duration && (
                <div className="absolute bottom-3 right-3 px-2.5 py-1 bg-black/80 text-white text-xs font-black rounded-lg backdrop-blur-sm">
                  {formatDuration(info.duration)}
                </div>
              )}
              {info.extractor && (
                <div className="absolute top-3 left-3 px-2.5 py-1 bg-black/70 text-white text-[10px] font-black rounded-lg uppercase backdrop-blur-sm">
                  {info.extractor}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="p-5 space-y-5">
        {/* Title + meta */}
        <div>
          <h2 className="font-black text-gray-900 dark:text-white text-lg leading-snug">{info.title}</h2>
          <div className="flex flex-wrap items-center gap-3 mt-2">
            {info.uploader   && <span className="flex items-center gap-1 text-[11px] font-bold text-gray-500"><User size={11}/>{info.uploader}</span>}
            {info.viewCount  && <span className="flex items-center gap-1 text-[11px] font-bold text-gray-500"><Eye size={11}/>{formatViews(info.viewCount)} views</span>}
            {info.likeCount  && <span className="flex items-center gap-1 text-[11px] font-bold text-gray-500"><Heart size={11}/>{formatViews(info.likeCount)}</span>}
            {info.uploadDate && <span className="flex items-center gap-1 text-[11px] font-bold text-gray-500"><Calendar size={11}/>{formatUploadDate(info.uploadDate)}</span>}
            {info.duration   && <span className="flex items-center gap-1 text-[11px] font-bold text-gray-500"><Clock size={11}/>{formatDuration(info.duration)}</span>}
          </div>
          {info.description && (
            <div className="mt-2">
              <button onClick={() => setShowDesc(v => !v)} className="flex items-center gap-1 text-[10px] font-black text-gray-400 hover:text-gray-600 transition-colors">
                <Info size={10}/>{showDesc ? 'Hide' : 'Show'} description {showDesc ? <ChevronUp size={10}/> : <ChevronDown size={10}/>}
              </button>
              {showDesc && <p className="mt-2 text-[11px] text-gray-500 leading-relaxed whitespace-pre-line line-clamp-8 bg-gray-50 dark:bg-gray-800/50 rounded-xl p-3">{info.description}</p>}
            </div>
          )}
        </div>

        {/* Chapters */}
        {info.chapters?.length > 0 && (
          <div className="space-y-2">
            <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Chapters ({info.chapters.length})</p>
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto pr-1">
              {info.chapters.map((c, i) => (
                <span key={i} className="px-2 py-1 bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400 rounded-lg text-[10px] font-bold">
                  {fmtSec(c.start_time)} · {c.title}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Tabs */}
        <div className="flex gap-1 p-1 bg-gray-100 dark:bg-gray-800 rounded-xl overflow-x-auto scrollbar-none">
          {([
            { id: 'video'     as const, label: 'Download Video', shortLabel: 'Video', icon: Download  },
            { id: 'audio'     as const, label: 'Extract Audio',  shortLabel: 'Audio', icon: Music     },
            { id: 'clip'      as const, label: 'Trim & Clip',    shortLabel: 'Trim',  icon: Scissors  },
            { id: 'subtitles' as const, label: 'Subtitles',      shortLabel: 'Subs',  icon: Subtitles },
          ]).map(({ id, label, shortLabel, icon: Icon }) => (
            <button key={id} onClick={() => setTab(id)}
              className={`flex-1 min-w-[70px] sm:min-w-0 flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-[11px] font-black transition-all ${
                tab === id ? 'bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-sm' : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
              }`}>
              <Icon size={12} className="shrink-0" />
              <span className="hidden sm:inline">{label}</span>
              <span className="inline sm:hidden">{shortLabel}</span>
            </button>
          ))}
        </div>

        {/* ── Download Tab ── */}
        {tab === 'video' && (
          <div className="space-y-4">
            <div className="space-y-2">
              <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Select Quality</p>
              <QualityGrid formats={info.formats} selected={quality} onSelect={onQualityChange} />
            </div>
            <button onClick={onDownload} disabled={busy}
              className="w-full flex items-center justify-center gap-2 py-4 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 disabled:from-gray-200 disabled:to-gray-200 dark:disabled:from-gray-800 dark:disabled:to-gray-800 disabled:text-gray-400 text-white rounded-xl font-black text-sm transition-all shadow-lg shadow-blue-500/25 animate-all duration-300">
              {busy ? <><Loader2 size={16} className="animate-spin"/>Acquiring direct stream…</> : <><Download size={16}/>Download Video</>}
            </button>
            {busy && (
              <div className="p-4 bg-blue-50/55 dark:bg-blue-950/10 border border-blue-100 dark:border-blue-900/30 rounded-2xl space-y-3 animate-in slide-in-from-top-2 duration-300 text-left">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-black text-blue-700 dark:text-blue-400 uppercase tracking-wider">Bypassing &amp; Acquiring Stream</span>
                  <Loader2 className="w-3.5 h-3.5 text-blue-500 animate-spin" />
                </div>
                <div className="relative w-full h-1.5 bg-blue-100 dark:bg-blue-900/20 rounded-full overflow-hidden">
                  <div className="absolute top-0 bottom-0 left-0 bg-gradient-to-r from-blue-600 to-sky-600 rounded-full animate-shimmer" style={{
                    width: '35%'
                  }} />
                </div>
                <p className="text-[9px] text-gray-400 font-bold leading-normal">
                  Contacting mirror pool ➜ solver attestation ➜ native redirect triggered.
                </p>
              </div>
            )}
          </div>
        )}

        {/* ── Extract Audio Tab ── */}
        {tab === 'audio' && (
          <div className="space-y-4 text-left animate-in fade-in duration-300">
            {/* Format Selection */}
            <div className="space-y-2">
              <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Audio Format</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {AUDIO_FORMATS.map(fmt => {
                  const isSelected = audioFormat === fmt.value;
                  return (
                    <button
                      key={fmt.value}
                      onClick={() => setAudioFormat(fmt.value)}
                      className={`relative flex flex-col items-start p-3 rounded-xl border-2 transition-all ${
                        isSelected
                          ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 shadow-md shadow-blue-500/10'
                          : 'border-gray-200 dark:border-gray-700 hover:border-blue-300 dark:hover:border-blue-700 hover:bg-gray-50 dark:hover:bg-gray-800/50'
                      }`}
                    >
                      {isSelected && (
                        <div className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-blue-500 flex items-center justify-center">
                          <Check size={9} className="text-white" />
                        </div>
                      )}
                      <span className={`text-xs font-black ${isSelected ? 'text-blue-700 dark:text-blue-300' : 'text-gray-800 dark:text-gray-200'}`}>
                        {fmt.label}
                      </span>
                      <span className="text-[9px] text-gray-400 mt-0.5 leading-tight font-medium">
                        {fmt.desc}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Quality (Bitrate) Selection */}
            <div className="space-y-2">
              <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Audio Quality (Bitrate)</p>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {AUDIO_QUALITIES.map(q => {
                  const isSelected = audioQuality === q.value;
                  return (
                    <button
                      key={q.value}
                      onClick={() => setAudioQuality(q.value)}
                      className={`relative flex flex-col items-start p-3 rounded-xl border-2 transition-all ${
                        isSelected
                          ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 shadow-md shadow-blue-500/10'
                          : 'border-gray-200 dark:border-gray-700 hover:border-blue-300 dark:hover:border-blue-700 hover:bg-gray-50 dark:hover:bg-gray-800/50'
                      }`}
                    >
                      {isSelected && (
                        <div className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-blue-500 flex items-center justify-center">
                          <Check size={9} className="text-white" />
                        </div>
                      )}
                      <span className={`text-xs font-black ${isSelected ? 'text-blue-700 dark:text-blue-300' : 'text-gray-800 dark:text-gray-200'}`}>
                        {q.label}
                      </span>
                      <span className="text-[9px] text-gray-400 mt-0.5 leading-tight font-medium">
                        {q.desc}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {audioErr  && <p className="text-[11px] font-bold text-red-500">{audioErr}</p>}
            {audioDone && <p className="text-[11px] font-black text-emerald-600">✓ {audioDone}</p>}

            <button
              onClick={handleAudioExtract}
              disabled={audioBusy}
              className="w-full flex items-center justify-center gap-2 py-4 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 disabled:from-gray-200 disabled:to-gray-200 dark:disabled:from-gray-800 dark:disabled:to-gray-800 disabled:text-gray-400 text-white rounded-xl font-black text-sm transition-all shadow-lg shadow-blue-500/25 duration-300"
            >
              {audioBusy ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  Extracting Audio track…
                </>
              ) : (
                <>
                  <Music size={16} />
                  Extract Audio ({audioFormat.toUpperCase()})
                </>
              )}
            </button>

            {audioBusy && (
              <div className="p-4 bg-blue-50/55 dark:bg-blue-950/10 border border-blue-100 dark:border-blue-900/30 rounded-2xl space-y-3 animate-in slide-in-from-top-2 duration-300 text-left">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-black text-blue-700 dark:text-blue-400 uppercase tracking-wider">Extracting &amp; Converting Audio</span>
                  <Loader2 className="w-3.5 h-3.5 text-blue-500 animate-spin" />
                </div>
                <div className="relative w-full h-1.5 bg-blue-100 dark:bg-blue-900/20 rounded-full overflow-hidden">
                  <div className="absolute top-0 bottom-0 left-0 bg-gradient-to-r from-blue-600 to-sky-600 rounded-full animate-shimmer" style={{
                    width: '35%'
                  }} />
                </div>
                <p className="text-[9px] text-gray-400 font-bold leading-normal">
                  Demuxing audio stream ➜ conversion pipeline starting ➜ final stream redirect.
                </p>
              </div>
            )}
          </div>
        )}

        {/* ── Clip Tab ── */}
        {tab === 'clip' && (
          <div className="space-y-4">
            {/* Visual Timeline Section */}
            {info.duration && (
              <div className="space-y-3 p-4 bg-gray-50 dark:bg-gray-800/40 rounded-2xl border border-gray-200 dark:border-gray-700 text-left animate-in fade-in duration-300">
                <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Visual Timeline</p>
                <div className="space-y-3 pt-1">
                  {/* Start Point Slider */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-[9px] font-bold text-gray-400">
                      <span className="text-blue-500 font-black">Start Cut: {formatParts(startParts)}</span>
                      <span>Video Duration: {fmtSec(info.duration)}</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max={info.duration}
                      step="0.1"
                      value={clipStart || '0'}
                      onChange={e => setClipStart(e.target.value)}
                      className="w-full h-1 bg-gray-200 dark:bg-gray-700 rounded-lg appearance-none cursor-pointer accent-blue-600"
                    />
                  </div>
                  {/* End Point Slider */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-[9px] font-bold text-gray-400">
                      <span className="text-blue-500 font-black">End Cut: {formatParts(endParts)}</span>
                      <span>Video Duration: {fmtSec(info.duration)}</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max={info.duration}
                      step="0.1"
                      value={clipEnd !== '' ? clipEnd : String(Math.floor(info.duration))}
                      onChange={e => setClipEnd(e.target.value)}
                      className="w-full h-1 bg-gray-200 dark:bg-gray-700 rounded-lg appearance-none cursor-pointer accent-blue-600"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Quick Range Presets */}
            {info.duration && (
              <div className="space-y-1.5 text-left">
                <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Quick Trimming Presets</p>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { label: 'First 30s', start: 0, end: 30 },
                    { label: 'First 60s', start: 0, end: 60 },
                    { label: 'First 5m',  start: 0, end: 300 },
                    { label: 'First 10m', start: 0, end: 600 },
                    { label: 'Reset Selection', start: 0, end: null }
                  ].map(preset => (
                    <button
                      key={preset.label}
                      onClick={() => {
                        setClipStart(String(preset.start));
                        setClipEnd(preset.end !== null ? String(Math.min(preset.end, info.duration || 99999)) : '');
                      }}
                      className="px-2.5 py-1.5 bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/20 dark:hover:bg-blue-900/30 border border-blue-100 dark:border-blue-900/10 text-blue-600 dark:text-blue-400 rounded-xl text-[10px] font-bold transition-all"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-left">
              {/* Start Time Box */}
              <div className="p-3 bg-gray-50 dark:bg-gray-800/40 border border-gray-200 dark:border-gray-700 rounded-2xl space-y-1.5 animate-in fade-in duration-300">
                <label className="text-[10px] font-black uppercase tracking-widest text-gray-400">Start Time (HH:MM:SS.mmm)</label>
                <div className="flex items-center gap-1">
                  <input type="number" min="0" value={startParts.h || ''} onChange={e => handleStartPartChange('h', e.target.value)} placeholder="00" className="w-12 text-center p-1.5 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-bold text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500"/>
                  <span className="text-gray-400 font-bold">:</span>
                  <input type="number" min="0" max="59" value={startParts.m || ''} onChange={e => handleStartPartChange('m', e.target.value)} placeholder="00" className="w-12 text-center p-1.5 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-bold text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500"/>
                  <span className="text-gray-400 font-bold">:</span>
                  <input type="number" min="0" max="59" value={startParts.s || ''} onChange={e => handleStartPartChange('s', e.target.value)} placeholder="00" className="w-12 text-center p-1.5 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-bold text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500"/>
                  <span className="text-gray-400 font-bold">.</span>
                  <input type="number" min="0" max="999" value={startParts.ms || ''} onChange={e => handleStartPartChange('ms', e.target.value)} placeholder="000" className="w-16 text-center p-1.5 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-bold text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500"/>
                </div>
                <p className="text-[10px] text-blue-500 font-black">{formatParts(startParts)}</p>
                
                {/* Steppers */}
                <div className="flex items-center gap-1 pt-1 border-t border-gray-100 dark:border-gray-800/60 flex-wrap">
                  <button onClick={() => setClipStart(prev => String(Math.max(0, (parseFloat(prev)||0) - 5)))} className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 rounded text-[9px] font-black text-gray-500 hover:bg-gray-200 shadow-sm">-5s</button>
                  <button onClick={() => setClipStart(prev => String(Math.max(0, (parseFloat(prev)||0) - 1)))} className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 rounded text-[9px] font-black text-gray-500 hover:bg-gray-200 shadow-sm">-1s</button>
                  <button onClick={() => setClipStart(prev => String(Math.max(0, (parseFloat(prev)||0) - 0.1)))} className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 rounded text-[9px] font-black text-gray-500 hover:bg-gray-200 shadow-sm">-0.1s</button>
                  <button onClick={() => setClipStart(prev => String(Math.min(info.duration || 99999, (parseFloat(prev)||0) + 0.1)))} className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 rounded text-[9px] font-black text-gray-500 hover:bg-gray-200 shadow-sm">+0.1s</button>
                  <button onClick={() => setClipStart(prev => String(Math.min(info.duration || 99999, (parseFloat(prev)||0) + 1)))} className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 rounded text-[9px] font-black text-gray-500 hover:bg-gray-200 shadow-sm">+1s</button>
                  <button onClick={() => setClipStart(prev => String(Math.min(info.duration || 99999, (parseFloat(prev)||0) + 5)))} className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 rounded text-[9px] font-black text-gray-500 hover:bg-gray-200 shadow-sm">+5s</button>
                </div>
              </div>

              {/* End Time Box */}
              <div className="p-3 bg-gray-50 dark:bg-gray-800/40 border border-gray-200 dark:border-gray-700 rounded-2xl space-y-1.5 animate-in fade-in duration-300">
                <label className="text-[10px] font-black uppercase tracking-widest text-gray-400">End Time (HH:MM:SS.mmm)</label>
                <div className="flex items-center gap-1">
                  <input type="number" min="0" value={endParts.h || ''} onChange={e => handleEndPartChange('h', e.target.value)} placeholder="00" className="w-12 text-center p-1.5 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-bold text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500"/>
                  <span className="text-gray-400 font-bold">:</span>
                  <input type="number" min="0" max="59" value={endParts.m || ''} onChange={e => handleEndPartChange('m', e.target.value)} placeholder="00" className="w-12 text-center p-1.5 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-bold text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500"/>
                  <span className="text-gray-400 font-bold">:</span>
                  <input type="number" min="0" max="59" value={endParts.s || ''} onChange={e => handleEndPartChange('s', e.target.value)} placeholder="00" className="w-12 text-center p-1.5 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-bold text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500"/>
                  <span className="text-gray-400 font-bold">.</span>
                  <input type="number" min="0" max="999" value={endParts.ms || ''} onChange={e => handleEndPartChange('ms', e.target.value)} placeholder="000" className="w-16 text-center p-1.5 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-bold text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500"/>
                </div>
                <p className="text-[10px] text-blue-500 font-black">{formatParts(endParts)}</p>
                
                {/* Steppers */}
                <div className="flex items-center gap-1 pt-1 border-t border-gray-100 dark:border-gray-800/60 flex-wrap">
                  <button onClick={() => setClipEnd(prev => String(Math.max(0, (parseFloat(prev)||info.duration||0) - 5)))} className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 rounded text-[9px] font-black text-gray-500 hover:bg-gray-200 shadow-sm">-5s</button>
                  <button onClick={() => setClipEnd(prev => String(Math.max(0, (parseFloat(prev)||info.duration||0) - 1)))} className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 rounded text-[9px] font-black text-gray-500 hover:bg-gray-200 shadow-sm">-1s</button>
                  <button onClick={() => setClipEnd(prev => String(Math.max(0, (parseFloat(prev)||info.duration||0) - 0.1)))} className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 rounded text-[9px] font-black text-gray-500 hover:bg-gray-200 shadow-sm">-0.1s</button>
                  <button onClick={() => setClipEnd(prev => String(Math.min(info.duration || 99999, (parseFloat(prev)||info.duration||0) + 0.1)))} className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 rounded text-[9px] font-black text-gray-500 hover:bg-gray-200 shadow-sm">+0.1s</button>
                  <button onClick={() => setClipEnd(prev => String(Math.min(info.duration || 99999, (parseFloat(prev)||info.duration||0) + 1)))} className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 rounded text-[9px] font-black text-gray-500 hover:bg-gray-200 shadow-sm">+1s</button>
                  <button onClick={() => setClipEnd(prev => String(Math.min(info.duration || 99999, (parseFloat(prev)||info.duration||0) + 5)))} className="px-1.5 py-0.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 rounded text-[9px] font-black text-gray-500 hover:bg-gray-200 shadow-sm">+5s</button>
                </div>
              </div>
            </div>

            {clipStart && clipEnd && parseFloat(clipEnd) > parseFloat(clipStart) && (
              <div className="flex items-center gap-2 px-3 py-2 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800 rounded-xl animate-in zoom-in duration-300">
                <Scissors size={12} className="text-blue-500"/>
                <p className="text-[11px] font-black text-blue-700 dark:text-blue-400">Clip Length: {fmtSec(parseFloat(clipEnd)-parseFloat(clipStart))} target segment</p>
              </div>
            )}
            {clipErr && <p className="text-[11px] font-bold text-red-500">{clipErr}</p>}
            {clipDone && <p className="text-[11px] font-black text-emerald-600">✓ {clipDone}</p>}
            <button onClick={handleClip} disabled={clipBusy || !clipStart}
              className="w-full flex items-center justify-center gap-2 py-4 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 disabled:from-gray-200 disabled:to-gray-200 dark:disabled:from-gray-800 dark:disabled:to-gray-800 disabled:text-gray-400 text-white rounded-xl font-black text-sm transition-all shadow-lg shadow-blue-500/25">
              {clipBusy ? <><Loader2 size={16} className="animate-spin"/>Trimming Media Segment…</> : <><Scissors size={16}/>Download Clip</>}
            </button>
            {clipBusy && (
              <div className="p-4 bg-blue-50/55 dark:bg-blue-950/10 border border-blue-100 dark:border-blue-900/30 rounded-2xl space-y-3 animate-in slide-in-from-top-2 duration-300 text-left">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-black text-blue-700 dark:text-blue-400 uppercase tracking-wider">Trimming Media Segment</span>
                  <Loader2 className="w-3.5 h-3.5 text-blue-500 animate-spin" />
                </div>
                <div className="relative w-full h-1.5 bg-blue-100 dark:bg-blue-900/20 rounded-full overflow-hidden">
                  <div className="absolute top-0 bottom-0 left-0 bg-gradient-to-r from-blue-600 to-sky-600 rounded-full animate-shimmer" style={{
                    width: '35%'
                  }} />
                </div>
                <p className="text-[9px] text-gray-400 font-bold leading-normal">
                  Applying start-cut {clipStart}s ➜ end-cut {clipEnd || 'end'}s ➜ extracting target frames.
                </p>
              </div>
            )}
          </div>
        )}

        {/* ── Subtitles Tab ── */}
        {tab === 'subtitles' && (
          <div className="space-y-4">
            {info.subtitles.length === 0 ? (
              <div className="text-center py-8 text-gray-400">
                <Subtitles size={32} className="mx-auto mb-2 opacity-20"/>
                <p className="text-sm font-bold">No subtitles available</p>
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Language ({info.subtitles.length})</p>
                  <div className="flex flex-wrap gap-2 max-h-36 overflow-y-auto">
                    {info.subtitles.map((s: SubtitleTrack) => (
                      <button key={s.lang} onClick={() => setSubLang(s.lang)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-black border-2 transition-all ${
                          subLang === s.lang ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 text-blue-600' : 'border-gray-200 dark:border-gray-700 text-gray-500 hover:border-blue-300'
                        }`}>
                        {s.name}{s.auto && <span className="ml-1 text-[9px] opacity-50">auto</span>}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Format</p>
                  <div className="flex gap-2">
                    {['srt','vtt','ass'].map(f => (
                      <button key={f} onClick={() => setSubFormat(f)}
                        className={`px-4 py-2 rounded-xl text-xs font-black border-2 uppercase transition-all ${
                          subFormat === f ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 text-blue-600' : 'border-gray-200 dark:border-gray-700 text-gray-500 hover:border-blue-300'
                        }`}>{f}</button>
                    ))}
                  </div>
                </div>
                {subErr  && <p className="text-[11px] font-bold text-red-500">{subErr}</p>}
                {subDone && <p className="text-[11px] font-black text-emerald-600">✓ {subDone}</p>}
                <button onClick={handleSubs} disabled={subBusy}
                  className="w-full flex items-center justify-center gap-2 py-4 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 disabled:from-gray-200 disabled:to-gray-200 dark:disabled:from-gray-800 dark:disabled:to-gray-800 disabled:text-gray-400 text-white rounded-xl font-black text-sm transition-all shadow-lg shadow-blue-500/25">
                  {subBusy ? <><Loader2 size={16} className="animate-spin"/>Downloading…</> : <><Subtitles size={16}/>Download Subtitles</>}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Download Queue Panel ──────────────────────────────────────────────────────
function DownloadQueue({ queue, onClear }: { queue: QueueItem[]; onClear: () => void }) {
  if (queue.length === 0) return null;
  const done    = queue.filter(q => q.status === 'done').length;
  const errors  = queue.filter(q => q.status === 'error').length;
  const active  = queue.filter(q => q.status === 'downloading').length;
  const pending = queue.filter(q => q.status === 'pending').length;

  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-200 dark:border-gray-800 shadow-sm overflow-hidden">
      <div className="px-5 py-3 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <Download size={13} className="text-blue-500"/>
            <span className="text-[10px] font-black uppercase tracking-widest text-gray-500">Download Queue</span>
          </div>
          <div className="flex items-center gap-2">
            {active  > 0 && <span className="px-2 py-0.5 bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 rounded-full text-[9px] font-black">{active} active</span>}
            {pending > 0 && <span className="px-2 py-0.5 bg-amber-100 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 rounded-full text-[9px] font-black">{pending} pending</span>}
            {done    > 0 && <span className="px-2 py-0.5 bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 rounded-full text-[9px] font-black">{done} done</span>}
            {errors  > 0 && <span className="px-2 py-0.5 bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400 rounded-full text-[9px] font-black">{errors} failed</span>}
          </div>
        </div>
        {done + errors === queue.length && (
          <button onClick={onClear} className="text-[10px] font-black text-gray-400 hover:text-gray-600 transition-colors">Clear</button>
        )}
      </div>
      <div className="divide-y divide-gray-100 dark:divide-gray-800 max-h-64 overflow-y-auto">
        {queue.map(item => (
          <div key={item.id} className="flex items-center gap-3 px-5 py-3">
            <div className="shrink-0">
              {item.status === 'downloading' && <Loader2 size={14} className="text-blue-500 animate-spin"/>}
              {item.status === 'done'        && <Check size={14} className="text-emerald-500"/>}
              {item.status === 'error'       && <AlertCircle size={14} className="text-red-500"/>}
              {item.status === 'pending'     && <Clock size={14} className="text-amber-500"/>}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-bold text-gray-800 dark:text-gray-200 truncate">{item.title}</p>
              <p className="text-[10px] text-gray-400 font-bold">
                {item.status === 'done'        && (item.filename || 'Downloaded')}
                {item.status === 'error'       && <span className="text-red-500">{item.error}</span>}
                {item.status === 'downloading' && 'Downloading…'}
                {item.status === 'pending'     && `Queued · ${item.quality}`}
              </p>
            </div>
            <span className={`text-[9px] font-black px-2 py-0.5 rounded-full ${
              item.status === 'done'        ? 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600' :
              item.status === 'error'       ? 'bg-red-100 dark:bg-red-900/30 text-red-600' :
              item.status === 'downloading' ? 'bg-blue-100 dark:bg-blue-900/30 text-blue-600' :
              'bg-gray-100 dark:bg-gray-800 text-gray-500'
            }`}>{item.quality}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Playlist Panel ────────────────────────────────────────────────────────────
function PlaylistPanel({ entries, onDownloadSelected }: {
  entries: PlaylistEntry[];
  onDownloadSelected: (
    selected: PlaylistEntry[],
    mode: 'video' | 'audio',
    formatOrQuality: string,
    audioQuality?: string
  ) => void;
}) {
  const [selected, setSelected] = useState<Set<number>>(new Set(entries.map(e => e.index)));
  const allSelected = selected.size === entries.length;

  const [playlistMode, setPlaylistMode] = useState<'video' | 'audio'>('video');
  const [videoQuality, setVideoQuality] = useState('best');
  const [audioFormat, setAudioFormat] = useState<AudioFormat>('mp3');
  const [audioQuality, setAudioQuality] = useState<AudioQuality>('256');

  const toggle = (idx: number) => setSelected(prev => {
    const next = new Set(prev);
    next.has(idx) ? next.delete(idx) : next.add(idx);
    return next;
  });

  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(entries.map(e => e.index)));

  return (
    <div className="space-y-4">
      {/* Control console */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-200 dark:border-gray-800 shadow-sm p-5 space-y-5 text-left">
        {/* Header selection control */}
        <div className="flex items-center justify-between gap-4 flex-wrap pb-3 border-b border-gray-100 dark:border-gray-800">
          <div className="flex items-center gap-2">
            <List size={14} className="text-blue-500"/>
            <span className="text-[10px] font-black uppercase tracking-widest text-gray-500">{entries.length} Playlist Items</span>
          </div>

          <div className="flex items-center gap-3">
            {/* Mode Switcher */}
            <div className="flex gap-1 p-0.5 bg-gray-100 dark:bg-gray-800 rounded-lg">
              {(['video', 'audio'] as const).map(m => (
                <button
                  key={m}
                  onClick={() => setPlaylistMode(m)}
                  className={`px-3 py-1.5 rounded-md text-[10px] font-black uppercase tracking-wider transition-all ${
                    playlistMode === m
                      ? 'bg-white dark:bg-gray-900 text-blue-600 dark:text-blue-400 shadow-sm'
                      : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>

            <button onClick={toggleAll} className="flex items-center gap-1.5 text-[11px] font-black text-blue-600 hover:text-blue-500 transition-colors">
              {allSelected ? <CheckSquare size={13}/> : <Square size={13}/>}
              {allSelected ? 'Deselect All' : 'Select All'}
            </button>
          </div>
        </div>

        {/* Video Mode Config Panel */}
        {playlistMode === 'video' ? (
          <div className="space-y-2 animate-in fade-in duration-300">
            <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Download Quality (Video)</p>
            <div className="flex flex-wrap gap-2">
              {[
                { value: 'best', label: 'Best Quality' },
                { value: '1080', label: '1080p FHD' },
                { value: '720',  label: '720p HD'  },
                { value: '480',  label: '480p SD'  },
                { value: '360',  label: '360p Low' },
              ].map(q => (
                <button
                  key={q.value}
                  onClick={() => setVideoQuality(q.value)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-black border-2 transition-all ${
                    videoQuality === q.value
                      ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 text-blue-600'
                      : 'border-gray-200 dark:border-gray-700 text-gray-500 hover:border-blue-300'
                  }`}
                >
                  {q.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          /* Audio Mode Config Panel */
          <div className="space-y-4 animate-in fade-in duration-300">
            <div className="space-y-2">
              <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Audio Format</p>
              <div className="flex flex-wrap gap-2">
                {AUDIO_FORMATS.slice(0, 5).map(fmt => (
                  <button
                    key={fmt.value}
                    onClick={() => setAudioFormat(fmt.value)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-black border-2 transition-all ${
                      audioFormat === fmt.value
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 text-blue-600'
                        : 'border-gray-200 dark:border-gray-700 text-gray-500 hover:border-blue-300'
                    }`}
                  >
                    {fmt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Audio Quality (Bitrate)</p>
              <div className="flex flex-wrap gap-2">
                {AUDIO_QUALITIES.map(q => (
                  <button
                    key={q.value}
                    onClick={() => setAudioQuality(q.value)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-black border-2 transition-all ${
                      audioQuality === q.value
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 text-blue-600'
                        : 'border-gray-200 dark:border-gray-700 text-gray-500 hover:border-blue-300'
                    }`}
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Dynamic Download Action Button */}
        <button
          onClick={() => {
            const selectedList = entries.filter(e => selected.has(e.index));
            onDownloadSelected(
              selectedList,
              playlistMode,
              playlistMode === 'video' ? videoQuality : audioFormat,
              audioQuality
            );
          }}
          disabled={selected.size === 0}
          className="w-full flex items-center justify-center gap-2 py-4 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 disabled:from-gray-200 disabled:to-gray-200 dark:disabled:from-gray-800 dark:disabled:to-gray-800 disabled:text-gray-400 text-white rounded-xl font-black text-sm transition-all shadow-lg shadow-blue-500/25 duration-300"
        >
          {playlistMode === 'video' ? <Film size={16}/> : <Music size={16}/>}
          Download {selected.size} Item{selected.size !== 1 ? 's' : ''} as {playlistMode === 'video' ? 'Video' : 'Audio'}{' '}
          ·{' '}
          {playlistMode === 'video'
            ? videoQuality === 'best' ? 'Best Quality' : `${videoQuality}p`
            : `${audioFormat.toUpperCase()} (${audioQuality}kbps)`
          }
        </button>
      </div>

      {/* Video list */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-200 dark:border-gray-800 shadow-sm overflow-hidden">
        <div className="divide-y divide-gray-100 dark:divide-gray-800 max-h-[600px] overflow-y-auto">
          {entries.map(entry => {
            const isSelected = selected.has(entry.index);
            return (
              <div
                key={entry.index}
                onClick={() => toggle(entry.index)}
                className={`flex items-center gap-3 px-4 py-3 cursor-pointer transition-colors ${
                  isSelected ? 'bg-blue-50/50 dark:bg-blue-950/10' : 'hover:bg-gray-50 dark:hover:bg-gray-800/50'
                }`}
              >
                <div className={`w-5 h-5 rounded-md border-2 flex items-center justify-center shrink-0 transition-all ${
                  isSelected ? 'border-blue-500 bg-blue-500' : 'border-gray-300 dark:border-gray-600'
                }`}>
                  {isSelected && <Check size={11} className="text-white"/>}
                </div>
                {entry.thumbnail ? (
                  <img src={entry.thumbnail} alt={entry.title} className="w-16 h-10 rounded-lg object-cover shrink-0 bg-gray-100 dark:bg-gray-800"/>
                ) : (
                  <div className="w-16 h-10 rounded-lg bg-gray-100 dark:bg-gray-800 flex items-center justify-center shrink-0">
                    <Film size={16} className="text-gray-400"/>
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-gray-800 dark:text-gray-200 truncate">{entry.title}</p>
                  <div className="flex items-center gap-2 mt-0.5">
                    <span className="text-[10px] text-gray-400 font-bold">#{entry.index}</span>
                    {entry.duration && <span className="text-[10px] text-gray-400 font-bold">{formatDuration(entry.duration)}</span>}
                    {entry.uploader && <span className="text-[10px] text-gray-400 font-bold truncate">{entry.uploader}</span>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── Main Component ────────────────────────────────────────────────────────────
export default function VideoDownloader() {
  const [url,      setUrl]      = useState('');
  const [mode,     setMode]     = useState<Mode>('single');
  const [info,     setInfo]     = useState<VideoInfo | null>(null);
  const [playlist, setPlaylist] = useState<{ title: string; uploader: string | null; entries: PlaylistEntry[] } | null>(null);
  const [quality,  setQuality]  = useState('best');
  const [loading,  setLoading]  = useState(false);
  const [fetchingStep, setFetchingStep] = useState('');
  const [busy,     setBusy]     = useState(false);
  const [error,    setError]    = useState<string | null>(null);
  const [done,     setDone]     = useState<string | null>(null);
  const [health,   setHealth]   = useState<{ ok: boolean; tools: Record<string,string> } | null>(null);
  const [queue,    setQueue]    = useState<QueueItem[]>([]);
  const queueRef = useRef<QueueItem[]>([]);
  const lastFetchedUrl = useRef('');

  useEffect(() => { checkHealth().then(setHealth).catch(() => {}); }, []);

  const reset = () => { setUrl(''); setInfo(null); setPlaylist(null); setError(null); setDone(null); lastFetchedUrl.current = ''; };

  const handleFetch = useCallback(async () => {
    const trimmed = url.trim();
    if (!trimmed) return;
    lastFetchedUrl.current = trimmed;
    setLoading(true);
    setFetchingStep('Connecting to secure API...');
    setError(null); setInfo(null); setPlaylist(null); setDone(null);

    const steps = [
      'Connecting to secure API...',
      'Checking server region constraints...',
      'Bypassing YouTube bot challenges...',
      'Resolving video metadata & formats...'
    ];
    let stepIdx = 0;
    const interval = setInterval(() => {
      if (stepIdx < steps.length - 1) {
        stepIdx++;
        setFetchingStep(steps[stepIdx]);
      }
    }, 2000);

    try {
      if (mode === 'playlist') {
        const data = await fetchPlaylist(trimmed);
        if (data.isPlaylist) {
          setPlaylist({ title: data.title, uploader: data.uploader, entries: data.entries });
        } else {
          // Fell back to single video
          const videoData = await fetchVideoInfo(trimmed);
          setInfo(videoData);
          if (videoData.formats?.length > 0) {
            setQuality(videoData.formats[0].formatId);
          }
          setMode('single');
        }
      } else {
        const data = await fetchVideoInfo(trimmed);
        setInfo(data);
        if (data.formats?.length > 0) {
          setQuality(data.formats[0].formatId);
        }
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      clearInterval(interval);
      setLoading(false);
      setFetchingStep('');
    }
  }, [url, mode]);

  useEffect(() => {
    const trimmed = url.trim();
    if (!trimmed) return;

    let isValid = false;
    try {
      const u = new URL(trimmed);
      isValid = u.protocol === 'http:' || u.protocol === 'https:';
    } catch {}

    if (!isValid) return;

    // Skip if we already fetched or are currently fetching this URL
    if (lastFetchedUrl.current === trimmed) return;

    const timer = setTimeout(() => {
      handleFetch();
    }, 800);

    return () => clearTimeout(timer);
  }, [url, handleFetch]);

  const handleDownload = useCallback(async () => {
    if (!info) return;
    const targetFormat = info.formats.find(f => f.formatId === quality);
    
    // If the format already has a direct relative proxy URL, open it instantly.
    // This runs synchronously inside the click handler to bypass popup blockers and eliminates backend load.
    if (targetFormat?.directUrl && targetFormat.directUrl.startsWith('/')) {
      const targetUrl = `${BASE}${targetFormat.directUrl}`;
      const filename = targetFormat.height ? `${info.title}_${targetFormat.height}p.mp4` : `${info.title}.mp4`;
      const a = document.createElement('a');
      a.href = targetUrl;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setDone(`✓ Download started: ${filename}`);
      return;
    }

    setBusy(true); setError(null); setDone(null);
    try {
      const formatId = targetFormat?.formatId || quality;
      const downloadQuality = targetFormat?.height ? String(targetFormat.height) : 'best';
      const { filename } = await downloadVideo(info.webpage, downloadQuality, formatId);
      setDone(`✓ Download started: ${filename}`);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setTimeout(() => setBusy(false), 2000);
    }
  }, [info, quality]);

  // Sequential playlist download with queue tracking (supporting both Video and Audio modes)
  const handlePlaylistDownload = useCallback(async (
    entries: PlaylistEntry[],
    mode: 'video' | 'audio',
    formatOrQuality: string,
    audioQualitySetting?: string
  ) => {
    if (entries.length === 0) return;

    const items: QueueItem[] = entries.map(e => ({
      id:      `${e.index}-${Date.now()}`,
      title:   e.title,
      url:     e.url,
      quality: mode === 'video' ? (formatOrQuality === 'best' ? 'Best' : `${formatOrQuality}p`) : `${formatOrQuality.toUpperCase()} (${audioQualitySetting}k)`,
      status:  'pending' as const,
    }));

    queueRef.current = items;
    setQueue([...items]);

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      items[i] = { ...item, status: 'downloading' };
      setQueue([...items]);

      try {
        if (mode === 'video') {
          const { filename, isCobalt } = await downloadVideo(item.url, formatOrQuality);
          const finalName = isCobalt === false ? `${filename} (Direct Tab)` : filename;
          items[i] = { ...items[i], status: 'done', filename: finalName };
        } else {
          const { filename, isCobalt } = await downloadAudio(
            item.url,
            formatOrQuality as AudioFormat,
            (audioQualitySetting || '256') as AudioQuality
          );
          const finalName = isCobalt === false ? `${filename} (Direct Tab)` : filename;
          items[i] = { ...items[i], status: 'done', filename: finalName };
        }
      } catch (e: any) {
        items[i] = { ...items[i], status: 'error', error: e.message };
      }
      setQueue([...items]);

      // Small delay between downloads to avoid hammering the server
      if (i < items.length - 1) await new Promise(r => setTimeout(r, 800));
    }
  }, []);

  const isPlaylistUrl = url.includes('playlist') || url.includes('/channel/') || url.includes('/user/') || url.includes('@');

  return (
    <div className={`w-full max-w-4xl mx-auto space-y-5 animate-in fade-in slide-in-from-bottom-4 duration-500 ${(!info && !playlist) ? 'mt-14' : ''}`}>

      {/* Health warning */}
      {health && !health.ok && (
        <div className="flex items-start gap-3 px-4 py-3 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-2xl">
          <AlertCircle size={14} className="text-amber-500 shrink-0 mt-0.5"/>
          <div className="text-[11px] font-bold text-amber-700 dark:text-amber-400 space-y-0.5">
            <p className="font-black">Server tools not fully installed:</p>
            {Object.entries(health.tools).filter(([,v]) => v.includes('NOT')).map(([k,v]) => (
              <p key={k}><span className="font-black">{k}:</span> {v}</p>
            ))}
          </div>
        </div>
      )}

      {/* ── HERO INPUT CARD ── */}
      <div className="bg-white dark:bg-gray-950 rounded-3xl border border-gray-200 dark:border-gray-800 shadow-xl overflow-hidden">

        {/* Top accent bar */}
        <div className="h-1 bg-gradient-to-r from-blue-500 via-cyan-500 to-sky-500" />

        <div className="p-6 sm:p-8 space-y-6">
          {/* Header row */}
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-blue-100 dark:bg-blue-500/15 flex items-center justify-center">
                <Download size={20} className="text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <h2 className="text-gray-900 dark:text-white font-black text-xl leading-none">Video Downloader</h2>
                <p className="text-gray-400 text-[11px] font-semibold mt-1">1000+ sites · yt-dlp powered · HD to 4K</p>
              </div>
            </div>

            {/* Mode switcher */}
            <div className="flex gap-1 p-1 bg-gray-100 dark:bg-gray-800 rounded-xl">
              {([
                { id: 'single' as const, label: 'Single Video', icon: Film },
                { id: 'playlist' as const, label: 'Playlist', icon: List },
              ]).map(({ id, label, icon: Icon }) => (
                <button key={id} onClick={() => { setMode(id); setInfo(null); setPlaylist(null); setError(null); }}
                  className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-[11px] font-black transition-all ${
                    mode === id
                      ? 'bg-white dark:bg-gray-900 text-blue-600 dark:text-blue-400 shadow-sm'
                      : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
                  }`}>
                  <Icon size={12} />{label}
                </button>
              ))}
            </div>
          </div>

          {/* URL input */}
          <div className="space-y-3">
            <div className="flex gap-3">
              <div className="relative flex-1">
                <div className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400">
                  <Link2 size={16} />
                </div>
                <input
                  type="url"
                  value={url}
                  onChange={e => { setUrl(e.target.value); setInfo(null); setPlaylist(null); setError(null); setDone(null); lastFetchedUrl.current = ''; }}
                  onKeyDown={e => e.key === 'Enter' && handleFetch()}
                  placeholder={mode === 'playlist' ? 'Paste playlist or channel URL…' : 'Paste any video URL — YouTube, TikTok, Instagram…'}
                  className="w-full pl-11 pr-11 py-4 bg-gray-50 dark:bg-gray-900 border-2 border-gray-200 dark:border-gray-700 rounded-2xl text-sm font-semibold text-gray-800 dark:text-gray-200 placeholder-gray-400 focus:outline-none focus:border-blue-400 dark:focus:border-blue-500 focus:bg-white dark:focus:bg-gray-900 transition-all"
                />
                {url && (
                  <button onClick={reset} className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors">
                    <X size={15} />
                  </button>
                )}
              </div>
              <button
                onClick={handleFetch}
                disabled={!url.trim() || loading}
                className="flex items-center gap-2 px-7 py-4 bg-blue-600 hover:bg-blue-500 active:bg-blue-700 disabled:bg-gray-100 dark:disabled:bg-gray-800 disabled:text-gray-400 text-white rounded-2xl font-black text-sm transition-all shadow-lg shadow-blue-500/25 disabled:shadow-none shrink-0"
              >
                {loading ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />}
                <span className="hidden sm:inline">{loading ? 'Fetching…' : 'Fetch Info'}</span>
              </button>
            </div>

            {/* Playlist hint */}
            {isPlaylistUrl && mode === 'single' && (
              <div className="flex items-center gap-2 px-4 py-2.5 bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/20 rounded-xl">
                <Info size={12} className="text-blue-500 shrink-0" />
                <p className="text-[11px] font-bold text-blue-700 dark:text-blue-400">
                  Looks like a playlist URL.{' '}
                  <button onClick={() => setMode('playlist')} className="underline font-black hover:text-blue-600">
                    Switch to Playlist mode
                  </button>
                </p>
              </div>
            )}

            {loading && (
              <div className="p-4 bg-blue-50/50 dark:bg-blue-950/10 border border-blue-100 dark:border-blue-900/30 rounded-2xl space-y-2 animate-in slide-in-from-top-2 duration-300 text-left">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-black text-blue-700 dark:text-blue-400 uppercase tracking-wider">{fetchingStep}</span>
                  <Loader2 className="w-3.5 h-3.5 text-blue-500 animate-spin" />
                </div>
                <div className="relative w-full h-1.5 bg-blue-100 dark:bg-blue-900/20 rounded-full overflow-hidden">
                  <div className="absolute top-0 bottom-0 left-0 bg-gradient-to-r from-blue-600 to-sky-600 rounded-full animate-shimmer" style={{ width: '45%' }} />
                </div>
              </div>
            )}
          </div>

          {/* Supported sites */}
          <div className="flex flex-wrap gap-1.5">
            {SUPPORTED_SITES.map(s => (
              <span key={s} className="px-2.5 py-1 bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400 rounded-lg text-[10px] font-bold">
                {s}
              </span>
            ))}
          </div>
        </div>
      </div>



      {/* Error */}
      {error && (
        <div className="flex items-start gap-3 px-4 py-3.5 bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-800 rounded-2xl animate-in fade-in duration-200">
          <AlertCircle size={15} className="text-red-500 shrink-0 mt-0.5" />
          <p className="text-sm font-bold text-red-700 dark:text-red-400">{error}</p>
        </div>
      )}

      {/* Success */}
      {done && (
        <div className="flex items-center gap-3 px-4 py-3.5 bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800 rounded-2xl animate-in fade-in duration-200">
          <Check size={15} className="text-emerald-500 shrink-0" />
          <p className="text-sm font-black text-emerald-700 dark:text-emerald-400">{done}</p>
        </div>
      )}

      {/* Download queue */}
      <DownloadQueue queue={queue} onClear={() => setQueue([])} />

      {/* Single video result */}
      {info && mode === 'single' && (
        <VideoCard
          info={info}
          quality={quality}
          onQualityChange={setQuality}
          onDownload={handleDownload}
          busy={busy}
        />
      )}

      {/* Playlist result */}
      {playlist && mode === 'playlist' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-200 dark:border-gray-800 shadow-sm p-5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center shrink-0">
                <List size={18} className="text-blue-600" />
              </div>
              <div>
                <h2 className="font-black text-gray-900 dark:text-white text-base">{playlist.title}</h2>
                <p className="text-[11px] text-gray-500 font-bold">
                  {playlist.uploader && `${playlist.uploader} · `}{playlist.entries.length} videos
                </p>
              </div>
            </div>
          </div>
          <PlaylistPanel
            entries={playlist.entries}
            onDownloadSelected={handlePlaylistDownload}
          />
        </div>
      )}

      {/* Footer note */}
      <div className="flex items-start gap-3 px-4 py-3 bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/20 rounded-2xl">
        <Globe size={13} className="text-blue-500 shrink-0 mt-0.5" />
        <p className="text-[11px] text-blue-700 dark:text-blue-400 font-bold">
          Powered by Launch Your Concept — 1000+ sites supported. Downloads are processed server-side and streamed directly to you. No files are stored on the server.
        </p>
      </div>

      <div className="flex items-center justify-center gap-2 opacity-40 hover:opacity-100 transition-opacity pb-2">
        <Shield size={11} className="text-emerald-500" />
        <span className="text-[10px] font-black uppercase tracking-widest text-gray-500">No storage · Server-side · yt-dlp powered</span>
      </div>
    </div>
  );
}
