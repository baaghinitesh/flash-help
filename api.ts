// ─── Video Downloader API ─────────────────────────────────────────────────────
// In production: VITE_API_URL = 'https://flash-krrh.onrender.com'
// In local dev:  VITE_API_URL = '' → relative URLs → Vite proxy forwards to Render
export const BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');

export interface VideoFormat {
  formatId:    string;
  ext:         string;
  quality:     string;
  height:      number | null;
  filesize:    number | null;
  fps:         number | null;
  vcodec?:     string | null;
  acodec?:     string | null;
  tbr?:        number | null;
  hasVideo?:   boolean;
  hasAudio?:   boolean;
  needsMerge?: boolean;
  directUrl?:  string | null;  // direct CDN URL for zero-server-load download
}

export interface SubtitleTrack {
  lang:    string;
  name:    string;
  formats: string[];
  auto?:   boolean;
}

export interface VideoChapter {
  start_time: number;
  end_time:   number;
  title:      string;
}

export interface VideoInfo {
  title:        string;
  thumbnail:    string | null;
  thumbnails:   { url: string; width?: number; height?: number }[];
  duration:     number | null;
  uploader:     string | null;
  uploaderId:   string | null;
  viewCount:    number | null;
  likeCount:    number | null;
  uploadDate:   string | null;
  description:  string;
  extractor:    string | null;
  webpage:      string;
  playUrl?:     string | null;
  audioDirectUrl?: string | null; // direct m4a stream for zero-server-load audio
  formats:      VideoFormat[];
  subtitles:    SubtitleTrack[];
  hasSubtitles: boolean;
  hasAutoSubs:  boolean;
  chapters:     VideoChapter[];
  tags:         string[];
}

export interface PlaylistEntry {
  index:     number;
  id:        string;
  title:     string;
  url:       string;
  thumbnail: string | null;
  duration:  number | null;
  uploader:  string | null;
  selected?: boolean;
}

export interface PlaylistInfo {
  isPlaylist: boolean;
  title:      string;
  uploader:   string | null;
  count:      number;
  entries:    PlaylistEntry[];
}

export type AudioFormat  = 'mp3' | 'wav' | 'ogg' | 'aac' | 'flac' | 'm4a' | 'opus';
export type AudioQuality = '0' | '128' | '192' | '256' | '320';

async function apiPost(path: string, body: object): Promise<Response> {
  // Append a timestamp so browsers never serve a cached response containing
  // a stale Cobalt tunnel URL (tunnels are single-use and expire in ~60s).
  return fetch(`${BASE}/api/video${path}?_t=${Date.now()}`, {
    method:  'POST',
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
    body:    JSON.stringify(body),
  });
}

let cachedInstances: string[] = [];

export async function fetchVideoInfo(url: string): Promise<VideoInfo> {
  const res  = await apiPost('/info', { url });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to fetch video info');
  return data;
}

export async function fetchPlaylist(url: string): Promise<PlaylistInfo> {
  const res  = await apiPost('/playlist', { url });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to fetch playlist');
  return data;
}

export async function fetchAllFormats(url: string): Promise<{ formats: VideoFormat[]; title: string }> {
  const res  = await apiPost('/formats', { url });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to fetch formats');
  return data;
}

function triggerDownload(directUrl: string, filename: string, isCobalt?: boolean): void {
  // Prepend BASE to relative URLs so they resolve to the backend server
  const targetUrl = directUrl.startsWith('/') ? `${BASE}${directUrl}` : directUrl;

  // For relative (same-origin) URLs — /api/video/redirect — the browser follows the
  // 302 and the Content-Disposition header tells it to save the file. Use <a download>.
  // For absolute cross-origin CDN URLs, the `download` attribute is ignored by browsers
  // (security policy), so open in a new tab and let the CDN's headers trigger the save.
  if (targetUrl.startsWith('/') || targetUrl.startsWith(window.location.origin)) {
    const a = document.createElement('a');
    a.href = targetUrl;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } else {
    // Cross-origin: open directly — the CDN's Content-Disposition will prompt save
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
  }
}

export async function downloadVideo(
  url: string,
  quality: string,
  formatId?: string,
): Promise<{ blob: Blob; filename: string; isFallback?: boolean; isCobalt?: boolean }> {
  const res = await apiPost('/download', { url, quality, formatId });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as any).error || `Download failed (${res.status})`);
  }

  const contentType = res.headers.get('content-type') || '';

  if (contentType.includes('application/json')) {
    const data = await res.json();
    if (data.redirectUrl) {
      const filename = data.title ? `${data.title}.mp4` : 'video.mp4';
      triggerDownload(data.redirectUrl, filename, data.isCobalt);
      return { blob: new Blob(['ok'], { type: 'text/plain' }), filename, isFallback: true, isCobalt: !!data.isCobalt };
    }
  }

  // Fallback: server streamed the file directly
  const filename = decodeURIComponent(res.headers.get('X-Filename') || 'video.mp4');
  const blob = await res.blob();
  if (blob.size > 0) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); document.body.removeChild(a); }, 15000);
    return { blob, filename, isFallback: false, isCobalt: false };
  }
  throw new Error('Server returned an empty file. Please try again.');
}

export async function downloadAudio(
  url: string,
  format: AudioFormat = 'mp3',
  quality: AudioQuality = '192',
  startTime?: number,
  endTime?: number | null,
  formatId?: string,
): Promise<{ blob: Blob; filename: string; isFallback?: boolean; isCobalt?: boolean }> {
  const body: Record<string, any> = { url, format, quality };
  if (startTime !== undefined) body.startTime = startTime;
  if (endTime   !== undefined && endTime !== null) body.endTime = endTime;
  if (formatId) body.formatId = formatId;

  const res = await apiPost('/audio', body);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as any).error || `Conversion failed (${res.status})`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = await res.json();
    if (data.redirectUrl) {
      const ext = data.ext || 'm4a';
      const filename = data.title ? `${data.title}.${ext}` : `audio.${ext}`;
      triggerDownload(data.redirectUrl, filename, data.isCobalt);
      return { blob: new Blob(['ok'], { type: 'text/plain' }), filename, isFallback: true, isCobalt: !!data.isCobalt };
    }
  }

  // Fallback: server streamed the file directly
  const filename = decodeURIComponent(res.headers.get('X-Filename') || `audio.${format}`);
  const blob = await res.blob();
  if (blob.size > 0) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); document.body.removeChild(a); }, 15000);
    return { blob, filename, isFallback: false, isCobalt: false };
  }
  throw new Error('Server returned an empty audio file. Please try again.');
}

export async function downloadClip(
  url: string,
  startTime: number,
  endTime: number | null,
  quality: string = 'best',
  format: string = 'mp4',
): Promise<{ blob: Blob; filename: string }> {
  // Always POST — keeps spinner alive while server processes, then blob triggers download
  const body: Record<string, unknown> = { url, startTime, quality, format };
  if (endTime !== null && endTime !== undefined) body.endTime = endTime;

  const res = await apiPost('/clip', body);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as any).error || `Clip failed (${res.status})`);
  }
  const filename = decodeURIComponent(res.headers.get('X-Filename') || `clip.${format}`);
  const blob = await res.blob();
  return { blob, filename };
}

export async function downloadSubtitles(
  url: string,
  lang: string,
  format: string = 'srt',
): Promise<{ text: string; filename: string }> {
  const res = await apiPost('/subtitles', { url, lang, format });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as any).error || `Subtitle download failed (${res.status})`);
  }
  const filename = decodeURIComponent(res.headers.get('X-Filename') || `subtitles_${lang}.${format}`);
  const text = await res.text();
  return { text, filename };
}

export async function checkHealth(): Promise<{ ok: boolean; tools: Record<string, string> }> {
  const res = await fetch(`${BASE}/api/video/health`);
  return res.json();
}

// ── Formatters ────────────────────────────────────────────────────────────────

export function formatDuration(secs: number): string {
  if (!secs || isNaN(secs)) return '0:00';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatViews(n: number): string {
  if (!n) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000)     return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000)         return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function formatFilesize(bytes: number | null): string {
  if (!bytes) return '';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  if (bytes >= 1024)      return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

export function formatUploadDate(d: string | null): string {
  if (!d || d.length !== 8) return '';
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
}

// Quality presets — restricted to 720p maximum to avoid heavy server CPU rendering/merging.
export const QUALITY_PRESETS = [
  { value: 'best',  label: 'Best',   desc: 'Up to 720p direct/mirror',  badge: '★'   },
  { value: '720',   label: '720p',   desc: 'HD · high quality',        badge: 'HD'  },
  { value: '480',   label: '480p',   desc: 'Standard definition',      badge: 'SD'  },
  { value: '360',   label: '360p',   desc: 'Low quality',              badge: '360' },
];

export const AUDIO_FORMATS: { value: AudioFormat; label: string; desc: string; mime: string }[] = [
  { value: 'mp3',  label: 'MP3',  desc: 'Universal · lossy',      mime: 'audio/mpeg' },
  { value: 'aac',  label: 'AAC',  desc: 'Apple · streaming',      mime: 'audio/aac'  },
  { value: 'm4a',  label: 'M4A',  desc: 'iTunes · high quality',  mime: 'audio/mp4'  },
  { value: 'ogg',  label: 'OGG',  desc: 'Open source · web',      mime: 'audio/ogg'  },
  { value: 'opus', label: 'Opus', desc: 'Modern · low bitrate',   mime: 'audio/opus' },
  { value: 'flac', label: 'FLAC', desc: 'Lossless · large file',  mime: 'audio/flac' },
  { value: 'wav',  label: 'WAV',  desc: 'Uncompressed · largest', mime: 'audio/wav'  },
];

export const AUDIO_QUALITIES: { value: AudioQuality; label: string; desc: string }[] = [
  { value: '0',   label: 'Best VBR', desc: 'Variable bitrate, best quality' },
  { value: '320', label: '320 kbps', desc: 'Studio quality' },
  { value: '256', label: '256 kbps', desc: 'High quality' },
  { value: '192', label: '192 kbps', desc: 'Recommended' },
  { value: '128', label: '128 kbps', desc: 'Smaller file' },
];
