// ─── Video Routes ─────────────────────────────────────────────────────────────
// Powered by yt-dlp + Cobalt bypass pool. All processing optimized for scale.
//
// SETUP (run once on server):
//   pip install yt-dlp          # or: brew install yt-dlp
//   apt install ffmpeg          # or: brew install ffmpeg
//   yt-dlp -U                   # keep yt-dlp updated
//
// ENDPOINTS:
//   POST /api/video/info        — metadata + available formats (uses Cobalt fallback)
//   POST /api/video/playlist    — playlist extraction
//   POST /api/video/formats     — full format list with filesizes
//   POST /api/video/download    — stream video (prefers Cobalt bypass for zero server load)
//   POST /api/video/audio       — stream audio (prefers Cobalt bypass, client-side convert)
//   POST /api/video/clip        — download a time-range clip (disabled to protect performance)
//   POST /api/video/subtitles   — download subtitles as SRT/VTT/ASS
//   POST /api/video/probe       — deep ffprobe metadata
//   POST /api/video/thumbnail-proxy — proxy thumbnail to avoid CORS
//   GET  /api/video/redirect    — zero-bandwidth 302 redirect to direct CDN URL (for CORS-blocked googlevideo.com)
//   GET  /api/video/health      — check yt-dlp / ffmpeg installation

import { Router }   from 'express';
import * as cheerio from 'cheerio';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { tmpdir }   from 'os';
import { join }     from 'path';
import { readFile, unlink, readdir, writeFile } from 'fs/promises';
import rateLimit    from 'express-rate-limit';
import { Readable } from 'stream';
import { getPoToken, buildExtractorArgs } from '../services/poToken.js';

const execFileAsync = promisify(execFile);
const router = Router();

// ── Tool paths ────────────────────────────────────────────────────────────────
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { existsSync } from 'fs';
const __dirname = dirname(fileURLToPath(import.meta.url));
const BIN_DIR = resolve(__dirname, '../../bin');

// ── Cookie Initialization ───────────────────────────────────────────────────
let COOKIES_PATH = null;
async function initCookies() {
  const localCookies = resolve(__dirname, '../../cookies.txt');
  if (existsSync(localCookies)) {
    COOKIES_PATH = localCookies;
    console.log('🍪 Found local cookies.txt file.');
    return;
  }
  if (process.env.YOUTUBE_COOKIES) {
    try {
      COOKIES_PATH = join(tmpdir(), 'youtube_cookies.txt');
      await writeFile(COOKIES_PATH, process.env.YOUTUBE_COOKIES.trim(), 'utf-8');
      console.log('🍪 Saved YouTube cookies from environment variable.');
    } catch (err) {
      console.error('🍪 Failed to save YOUTUBE_COOKIES environment variable:', err);
    }
  }
}
initCookies().catch(() => {});

// Resolve yt-dlp
function resolveYtDlp() {
  const isWin = process.platform === 'win32';
  const localBinary = resolve(BIN_DIR, isWin ? 'yt-dlp.exe' : 'yt-dlp');
  if (existsSync(localBinary)) {
    return localBinary;
  }

  if (process.platform === 'linux') {
    const HOME = process.env.HOME || '/root';
    const candidates = [
      `${HOME}/.local/bin/yt-dlp`,   // pip3 install --user (Render)
      '/usr/local/bin/yt-dlp',        // pip3 install (system)
      '/usr/bin/yt-dlp',              // apt install
    ];
    for (const p of candidates) {
      if (existsSync(p)) return p;
    }
  }
  return 'yt-dlp';
}
const YTDLP   = resolveYtDlp();
const FFPROBE = process.platform === 'linux' ? '/usr/bin/ffprobe'   : (process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
const FFMPEG  = process.platform === 'linux' ? '/usr/bin/ffmpeg'    : (process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');

// ── Rate limiting ─────────────────────────────────────────────────────────────
const infoLimiter = rateLimit({
  windowMs: 60 * 1000, max: 30,
  message: { error: 'Too many requests. Please wait.' },
  standardHeaders: true, legacyHeaders: false,
});
const downloadLimiter = rateLimit({
  windowMs: 60 * 1000, max: 10,
  message: { error: 'Too many downloads. Please wait.' },
  standardHeaders: true, legacyHeaders: false,
});

// ── Cobalt Bypass Pool ────────────────────────────────────────────────────────
const COBALT_INSTANCES = [
  'https://cobaltapi.kittycat.boo',
  'https://dog.kittycat.boo',
  'https://fox.kittycat.boo',
  'https://api.cobalt.blackcat.sweeux.org',
  'https://api.cobalt.liubquanti.click',
  'https://cobaltapi.cjs.nz'
];

let DYNAMIC_COBALT_INSTANCES = [...COBALT_INSTANCES];
let lastScrapeTime = 0;

async function refreshCobaltInstances() {
  const now = Date.now();
  if (now - lastScrapeTime < 30 * 60 * 1000 && DYNAMIC_COBALT_INSTANCES.length > 0) {
    return;
  }

  try {
    console.log('🔄 Fetching latest Cobalt instances from cobalt.directory...');
    const res = await fetch('https://cobalt.directory/', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      },
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const $ = cheerio.load(html);
    const scraped = [];

    $('table.service-table tbody tr').each((i, el) => {
      const tr = $(el);
      const rating = tr.attr('class') || '';
      if (rating.includes('offline')) return;

      const tds = tr.find('td');
      if (tds.length >= 7) {
        const apiDomain = $(tds[1]).text().trim();
        const scoreText = $(tds[6]).text().trim();
        const score = parseInt(scoreText) || 0;

        if (apiDomain && !apiDomain.includes('Offline') && !apiDomain.includes('—')) {
          scraped.push({
            api: `https://${apiDomain}`,
            score,
            rating
          });
        }
      }
    });

    if (scraped.length > 0) {
      const sorted = scraped.sort((a, b) => b.score - a.score).map(item => item.api);
      const unique = Array.from(new Set([...sorted, ...COBALT_INSTANCES]));
      DYNAMIC_COBALT_INSTANCES = unique;
      lastScrapeTime = now;
      console.log(`✅ Dynamically loaded ${DYNAMIC_COBALT_INSTANCES.length} Cobalt instances.`);
    }
  } catch (err) {
    console.error('⚠️ Failed to scrape cobalt.directory:', err.message);
    if (DYNAMIC_COBALT_INSTANCES.length === 0) {
      DYNAMIC_COBALT_INSTANCES = [...COBALT_INSTANCES];
    }
  }
}

function getCobaltQuality(quality) {
  if (!quality || quality === 'best' || quality === 'Best') return '720';
  // Strip trailing 'p' so both '720' and '720p' work correctly
  const h = parseInt(String(quality).replace(/p$/i, ''));
  if (isNaN(h)) return '720';
  if (h >= 720) return '720';
  if (h >= 480) return '480';
  return '360';
}

async function fetchFromCobalt(url, options = {}) {
  await refreshCobaltInstances().catch(() => {});
  const activePool = DYNAMIC_COBALT_INSTANCES.slice(0, 10);

  // Try instances SEQUENTIALLY with byte verification.
  // We tried parallel + race before but fast-failing broken instances always won.
  // Sequential means we skip known-broken ones and only return a URL we know serves bytes.
  for (const inst of activePool) {
    try {
      const body = {
        url,
        videoQuality: options.videoQuality || '720',
        downloadMode: options.downloadMode || 'auto',
        audioFormat: options.audioFormat || 'mp3',
        filenameStyle: 'basic',
      };
      const res = await fetch(inst, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) { console.log(`  Cobalt ${inst}: HTTP ${res.status}`); continue; }
      const data = await res.json();
      if (!data || data.status === 'error') { console.log(`  Cobalt ${inst}: error — ${data?.error?.message}`); continue; }
      if (!data.url) { console.log(`  Cobalt ${inst}: no URL returned`); continue; }

      // Verify the tunnel actually serves bytes with a small Range fetch.
      // Broken tunnels return HTTP 200 with 0 bytes. We MUST check before returning
      // this URL to the client — a 0B tunnel is worse than no result at all.
      // This does consume a few bytes from the tunnel, but tunnels are NOT strictly
      // single-use for Range requests — the full body is still available after.
      const probe = await fetch(data.url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Range': 'bytes=0-4095',
        },
        signal: AbortSignal.timeout(8000),
      }).catch(() => null);

      if (!probe || (!probe.ok && probe.status !== 206)) {
        console.log(`  Cobalt ${inst}: tunnel probe HTTP ${probe?.status ?? 'timeout'} — skipping`);
        continue;
      }
      const probeBuf = await probe.arrayBuffer();
      if (probeBuf.byteLength < 100) {
        console.log(`  Cobalt ${inst}: tunnel returned ${probeBuf.byteLength} bytes — broken, skipping`);
        continue;
      }

      console.log(`✅ Cobalt ${inst}: tunnel verified (${probeBuf.byteLength} bytes probe). Returning.`);
      return { instance: inst, ...data };
    } catch (err) {
      console.log(`  Cobalt ${inst}: ${err.message?.slice(0, 80)}`);
    }
  }
  throw new Error('All Cobalt instances failed or returned empty tunnels');
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function getYouTubeId(url) {
  if (!url) return null;
  const regExp = /^.*(youtu\.be\/|v\/|u\/\w\/|embed\/|watch\?v=|&v=)([^#&?]*).*/;
  const match = url.match(regExp);
  return (match && match[2].length === 11) ? match[2] : null;
}

// Strip protocol and query, normalize
function sanitizeUrl(url) {
  if (!url || typeof url !== 'string') return null;
  try {
    const u = new URL(url.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch { return null; }
}

function normalizeVideoUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();

    // youtu.be/VIDEO_ID → youtube.com/watch?v=VIDEO_ID
    if (host === 'youtu.be') {
      const videoId = u.pathname.slice(1).split('/')[0];
      if (videoId) return `https://www.youtube.com/watch?v=${videoId}`;
    }

    // Strip params that cause "Sign in required" or bot-detection errors
    if (host.includes('youtube.com') || host === 'youtu.be') {
      const clean = new URL('https://www.youtube.com/watch');
      const v = u.searchParams.get('v');
      if (v) clean.searchParams.set('v', v);
      const t = u.searchParams.get('t');
      if (t) clean.searchParams.set('t', t);
      return clean.toString();
    }

    // For non-YouTube: strip known tracking/noise params
    ['si', 'pp', 'feature', 'src', 'ref', 'utm_source', 'utm_medium', 'utm_campaign',
     'list', 'start_radio', 'index'].forEach(p => u.searchParams.delete(p));
    return u.toString();
  } catch {
    return rawUrl;
  }
}

function safeFilename(raw, fallback = 'file') {
  if (!raw) return fallback;
  return raw.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 200) || fallback;
}

async function ytArgs(url, extra = []) {
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--no-check-certificate',
    '--socket-timeout', '30',
    '--retries', '3',
    '--fragment-retries', '3',
    '--extractor-retries', '3',
  ];
  if (process.env.PROXY_URL) {
    args.push('--proxy', process.env.PROXY_URL);
  }
  if (COOKIES_PATH) {
    args.push('--cookies', COOKIES_PATH);
  } else {
    // Try PO token first — this is the proper fix for datacenter bot detection.
    // Falls back to mweb client list if token generation failed.
    const tokenData = await getPoToken().catch(() => null);
    const extArgs = buildExtractorArgs(tokenData);
    if (extArgs) {
      args.push('--extractor-args', extArgs);
    } else {
      args.push('--extractor-args', 'youtube:player_client=mweb,tv_embedded,android');
    }
  }
  if (process.platform === 'linux') {
    args.push('--ffmpeg-location', '/usr/bin');
  }
  return [...args, ...extra, url];
}

function stripPlaylistParams(url) {
  try {
    const u = new URL(url);
    ['list', 'start_radio', 'index', 'pp'].forEach(p => u.searchParams.delete(p));
    return u.toString();
  } catch { return url; }
}

async function getVideoTitle(url) {
  try {
    const cleanUrl = stripPlaylistParams(url);
    const { stdout } = await execFileAsync(YTDLP, await ytArgs(cleanUrl, [
      '--print', 'title', '--skip-download',
    ]), { timeout: 15000 });
    return safeFilename(stdout.trim(), '');
  } catch { return ''; }
}

function fmtError(err) {
  const m = err.message || '';
  if (err.code === 'ENOENT')                                          return 'yt-dlp is not installed on the server.';
  if (m.includes('Unsupported URL') || m.includes('not a valid URL')) return 'URL not supported. Try YouTube, Twitter, Instagram, TikTok, Vimeo, etc.';
  if (m.includes('Sign in to confirm') || m.includes('not a bot'))                        return 'YouTube is blocking this server (bot detection on datacenter IPs). Add YOUTUBE_COOKIES to Render env to fix this.';
  if (m.includes('Private video') || m.includes('Sign in') || m.includes('members-only') || m.includes('This video is available to this channel')) return 'This video is private or requires login.';
  if (m.includes('Video unavailable') || m.includes('has been removed')) return 'This video is unavailable or has been removed.';
  if (m.includes('geo') || m.includes('not available in your country')) return 'This video is geo-blocked in the server region.';
  if (m.includes('copyright'))                                        return 'This video is blocked due to copyright.';
  if (m.includes('Precondition') || m.includes('403'))               return 'YouTube is blocking this request from the server IP. Try a different video or try again later.';
  return 'Could not process this URL. It may be private, geo-blocked, or unsupported.';
}

// ── POST /api/video/info ──────────────────────────────────────────────────────
router.post('/info', infoLimiter, async (req, res) => {
  const rawUrl = sanitizeUrl(req.body?.url);
  if (!rawUrl) return res.status(400).json({ error: 'Invalid URL' });

  const safeUrl = normalizeVideoUrl(rawUrl);

  try {
    const { stdout } = await execFileAsync(YTDLP, await ytArgs(safeUrl, [
      '--dump-json', '--skip-download',
    ]), { timeout: 30000 });

    const info = JSON.parse(stdout.trim());
    const allFmts = info.formats || [];

    const playFmt = allFmts.find(f => f.vcodec !== 'none' && f.acodec !== 'none' && f.ext === 'mp4' && f.url)
                 || allFmts.find(f => f.vcodec !== 'none' && f.acodec !== 'none' && f.url);
    const playUrl = playFmt ? playFmt.url : null;

    const audioDirect = allFmts.find(f => f.acodec !== 'none' && f.vcodec === 'none' && f.ext === 'm4a' && f.url)
                     || allFmts.find(f => f.acodec !== 'none' && f.vcodec === 'none' && f.url)
                     || allFmts.find(f => f.acodec !== 'none' && f.url);
    
    let audioDirectUrl = null;
    if (audioDirect && audioDirect.url) {
      const isGoogle = audioDirect.url.includes('googlevideo.com') || audioDirect.url.includes('googleusercontent.com');
      if (isGoogle) {
        const encoded = Buffer.from(audioDirect.url).toString('base64');
        audioDirectUrl = `/api/video/stream?url=${encodeURIComponent(encoded)}&filename=${encodeURIComponent(safeFilename(info.title || 'audio') + '.m4a')}`;
      } else {
        audioDirectUrl = audioDirect.url;
      }
    }

    const heights = [720, 480, 360];

    const qualityFormats = heights.map(h => {
      const f = allFmts.find(f => f.height === h && f.vcodec !== 'none' && f.acodec !== 'none' && f.ext === 'mp4')
             || allFmts.find(f => f.height === h && f.vcodec !== 'none' && f.acodec !== 'none')
             || allFmts.find(f => f.height === h && f.vcodec !== 'none' && f.ext === 'mp4')
             || allFmts.find(f => f.height === h && f.vcodec !== 'none');
      if (!f) return null;

      const audioFmt = allFmts.find(f => f.acodec !== 'none' && f.vcodec === 'none' && f.ext === 'm4a')
                    || allFmts.find(f => f.acodec !== 'none' && f.vcodec === 'none');
      const videoSize = f.filesize || f.filesize_approx || null;
      const audioSize = audioFmt ? (audioFmt.filesize || audioFmt.filesize_approx || 0) : 0;
      const totalSize = videoSize ? videoSize + audioSize : null;

      const needsMerge = f.acodec === 'none' || !f.acodec;

      let directUrl = null;
      if (!needsMerge && f.url) {
        const isGoogle = f.url.includes('googlevideo.com') || f.url.includes('googleusercontent.com');
        if (isGoogle) {
          const encoded = Buffer.from(f.url).toString('base64');
          directUrl = `/api/video/stream?url=${encodeURIComponent(encoded)}&filename=${encodeURIComponent(safeFilename(info.title || 'video') + '_' + h + 'p.mp4')}`;
        } else {
          directUrl = f.url;
        }
      }

      return {
        formatId:   f.format_id,
        ext:        'mp4',
        quality:    `${h}p`,
        height:     h,
        filesize:   totalSize,
        fps:        f.fps || null,
        vcodec:     f.vcodec || null,
        acodec:     f.acodec !== 'none' ? f.acodec : (audioFmt?.acodec || 'aac'),
        tbr:        f.tbr || null,
        needsMerge,
        directUrl,
      };
    }).filter(Boolean);

    const subtitles = Object.entries(info.subtitles || {}).map(([lang, tracks]) => ({
      lang,
      name:    (tracks[0] && tracks[0].name) ? tracks[0].name : lang,
      formats: tracks.map(t => t.ext).filter(Boolean),
    }));
    const autoSubs = Object.entries(info.automatic_captions || {}).map(([lang, tracks]) => ({
      lang,
      name:    `${(tracks[0] && tracks[0].name) ? tracks[0].name : lang} (auto)`,
      formats: tracks.map(t => t.ext).filter(Boolean),
      auto:    true,
    }));

    res.json({
      title:          info.title || 'Unknown',
      thumbnail:      info.thumbnail || null,
      thumbnails:     (info.thumbnails || []).slice(-3).reverse(),
      duration:       info.duration || null,
      uploader:       info.uploader || info.channel || null,
      uploaderId:     info.uploader_id || info.channel_id || null,
      viewCount:      info.view_count || null,
      likeCount:      info.like_count || null,
      uploadDate:     info.upload_date || null,
      description:    (info.description || '').slice(0, 500),
      extractor:      info.extractor_key || info.extractor || null,
      webpage:        info.webpage_url || safeUrl,
      playUrl,
      audioDirectUrl,
      cobaltInstances: DYNAMIC_COBALT_INSTANCES,
      formats: (() => {
        const isYouTube = safeUrl.includes('youtube.com') || safeUrl.includes('youtu.be');
        if (isYouTube) {
          // Expose resolutions up to 720p. Add Cobalt stubs for missing qualities up to 720p.
          const list = [];
          const has720  = qualityFormats.some(f => f.height === 720);
          const has480  = qualityFormats.some(f => f.height === 480);
          const has360  = qualityFormats.some(f => f.height === 360);
          if (!has720)  list.push({ formatId: 'cobalt-720p',  ext: 'mp4', quality: '720p',  height: 720,  filesize: null, fps: 30, needsMerge: false, directUrl: null });
          if (!has480)  list.push({ formatId: 'cobalt-480p',  ext: 'mp4', quality: '480p',  height: 480,  filesize: null, fps: 30, needsMerge: false, directUrl: null });
          if (!has360)  list.push({ formatId: 'cobalt-360p',  ext: 'mp4', quality: '360p',  height: 360,  filesize: null, fps: 30, needsMerge: false, directUrl: null });
          list.push(...qualityFormats);
          return list;
        } else {
          // Other platforms: Return all formats up to 720p, and include "Best Quality" Cobalt stub
          return [
            { formatId: 'best', ext: 'mp4', quality: 'Best Quality', height: 720, filesize: null, fps: null, needsMerge: false, directUrl: null },
            ...qualityFormats
          ];
        }
      })(),
      subtitles:      [...subtitles, ...autoSubs].slice(0, 20),
      hasSubtitles:   subtitles.length > 0,
      hasAutoSubs:    autoSubs.length > 0,
      chapters:       info.chapters || [],
      tags:           (info.tags || []).slice(0, 10),
    });
  } catch (err) {
    console.error('[video/info] ERROR:', err.message?.slice(0, 500));
    console.log('[video/info] YTDLP failed, trying Cobalt bypass pool...');
    try {
      const cobaltData = await fetchFromCobalt(safeUrl, { videoQuality: '720' });
      let title = 'Unknown Video';
      if (cobaltData.filename) {
        title = cobaltData.filename.replace(/\.[^/.]+$/, "");
      }
      const id = getYouTubeId(safeUrl);
      const thumbnail = id ? `https://img.youtube.com/vi/${id}/0.jpg` : null;
      const thumbnails = id ? [{ url: `https://img.youtube.com/vi/${id}/maxresdefault.jpg` }] : [];

      const encodedPlayUrl = Buffer.from(cobaltData.url).toString('base64');
      const proxyPlayUrl = `/api/video/stream?url=${encodeURIComponent(encodedPlayUrl)}&filename=${encodeURIComponent(title + '.mp4')}`;

      res.json({
        title:        title,
        thumbnail:    thumbnail,
        thumbnails:   thumbnails,
        duration:     null,
        uploader:     id ? 'YouTube' : 'Bypass Proxy',
        uploaderId:   null,
        viewCount:    null,
        likeCount:    null,
        uploadDate:   null,
        description:  'Loaded via Bypass Proxy due to YouTube datacenter blocks.',
        extractor:    id ? 'youtube' : 'bypass',
        webpage:      safeUrl,
        playUrl:      proxyPlayUrl,
        formats: [
          { formatId: 'cobalt-best',  ext: 'mp4', quality: 'Best Quality',       height: 720,  filesize: null, fps: null, needsMerge: false, directUrl: null },
          { formatId: 'cobalt-720p',  ext: 'mp4', quality: '720p',               height: 720,  filesize: null, fps: null, needsMerge: false, directUrl: null },
          { formatId: 'cobalt-480p',  ext: 'mp4', quality: '480p',               height: 480,  filesize: null, fps: null, needsMerge: false, directUrl: null },
          { formatId: 'cobalt-360p',  ext: 'mp4', quality: '360p',               height: 360,  filesize: null, fps: null, needsMerge: false, directUrl: null },
          { formatId: 'cobalt-audio', ext: 'mp3', quality: 'Audio Only',         height: null, filesize: null, fps: null, needsMerge: false, directUrl: null },
        ],
        subtitles:    [],
        hasSubtitles: false,
        hasAutoSubs:  false,
        chapters:     [],
        tags:         [],
        isBypass:     true
      });
    } catch (fallbackErr) {
      console.error('[video/info] BOTH YTDLP and Cobalt bypass pool failed:', fallbackErr.message);
      res.status(500).json({ error: fmtError(err) });
    }
  }
});

// ── POST /api/video/playlist ──────────────────────────────────────────────────
router.post('/playlist', infoLimiter, async (req, res) => {
  const safeUrl = sanitizeUrl(req.body?.url);
  if (!safeUrl) return res.status(400).json({ error: 'Invalid URL' });

  try {
    const { stdout } = await execFileAsync(YTDLP, await ytArgs(safeUrl, [
      '--flat-playlist',
      '--dump-single-json',
    ]), { timeout: 45000 });

    const data = JSON.parse(stdout.trim());

    if (data._type === 'video' || !data.entries) {
      return res.json({
        isPlaylist: false,
        title:      data.title || 'Unknown',
        entries:    [],
      });
    }

    const entries = (data.entries || []).map((e, i) => ({
      index:     i + 1,
      id:        e.id || '',
      title:     e.title || `Video ${i + 1}`,
      url:       e.url || e.webpage_url || `https://www.youtube.com/watch?v=${e.id}`,
      thumbnail: e.thumbnail || e.thumbnails?.[0]?.url || null,
      duration:  e.duration || null,
      uploader:  e.uploader || e.channel || null,
    }));

    res.json({
      isPlaylist:  true,
      title:       data.title || 'Playlist',
      uploader:    data.uploader || data.channel || null,
      count:       entries.length,
      entries,
    });
  } catch (err) {
    console.error('[video/playlist]', err.message?.slice(0, 300));
    res.status(500).json({ error: fmtError(err) });
  }
});

// ── POST /api/video/formats ──────────────────────────────────────────────────
router.post('/formats', infoLimiter, async (req, res) => {
  const safeUrl = sanitizeUrl(req.body?.url);
  if (!safeUrl) return res.status(400).json({ error: 'Invalid URL' });

  try {
    const { stdout } = await execFileAsync(YTDLP, await ytArgs(safeUrl, [
      '--dump-json', '--skip-download',
    ]), { timeout: 30000 });

    const info = JSON.parse(stdout.trim());
    const formats = (info.formats || []).map(f => ({
      formatId: f.format_id,
      ext:      f.ext,
      quality:  f.format_note || (f.height ? `${f.height}p` : f.format_id),
      height:   f.height || null,
      width:    f.width  || null,
      fps:      f.fps    || null,
      vcodec:   f.vcodec === 'none' ? null : f.vcodec,
      acodec:   f.acodec === 'none' ? null : f.acodec,
      filesize: f.filesize || f.filesize_approx || null,
      tbr:      f.tbr  || null,
      abr:      f.abr  || null,
      vbr:      f.vbr  || null,
      hasVideo: !!(f.vcodec && f.vcodec !== 'none'),
      hasAudio: !!(f.acodec && f.acodec !== 'none'),
      protocol: f.protocol || null,
    }));

    const isYouTube = safeUrl.includes('youtube.com') || safeUrl.includes('youtu.be');
    if (isYouTube) {
      const has1080 = formats.some(f => f.height === 1080);
      const has720  = formats.some(f => f.height === 720);
      const has480  = formats.some(f => f.height === 480);
      
      if (!has1080) formats.push({ formatId: 'cobalt-1080p', ext: 'mp4', quality: '1080p', height: 1080, hasVideo: true, hasAudio: true });
      if (!has720)  formats.push({ formatId: 'cobalt-720p',  ext: 'mp4', quality: '720p',  height: 720,  hasVideo: true, hasAudio: true });
      if (!has480)  formats.push({ formatId: 'cobalt-480p',  ext: 'mp4', quality: '480p',  height: 480,  hasVideo: true, hasAudio: true });
    }

    res.json({ formats, title: info.title });
  } catch (err) {
    res.status(500).json({ error: fmtError(err) });
  }
});

// ── POST /api/video/download ──────────────────────────────────────────────────
router.all('/download', downloadLimiter, async (req, res) => {
  const rawUrl = sanitizeUrl(req.body?.url || req.query?.url);
  if (!rawUrl) return res.status(400).json({ error: 'Invalid URL' });

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');

  const safeUrl = normalizeVideoUrl(rawUrl);
  const { quality = 'best', formatId, fallback } = req.method === 'POST' ? req.body : req.query;
  const cleanUrl = stripPlaylistParams(safeUrl);
  const isYouTube = safeUrl.includes('youtube.com') || safeUrl.includes('youtu.be');

  // ── URL routing helpers ────────────────────────────────────────────────────
  // googlevideo.com URLs are IP-signed: the URL embeds &ip= of the machine that
  // requested it via yt-dlp. If the browser tries to fetch it directly from a
  // different IP it gets a 403 / 0 bytes. Solution: pipe through /stream so the
  // server (same IP that ran yt-dlp) fetches it and relays the bytes to the browser.
  //
  // Cobalt tunnel URLs have NO IP binding — the browser can hit them directly via
  // a 302 /redirect with zero bytes through this server.
  function makeStreamUrl(googleUrl, filename) {
    const encoded = Buffer.from(googleUrl).toString('base64');
    return `/api/video/stream?url=${encodeURIComponent(encoded)}&filename=${encodeURIComponent(filename)}`;
  }
  function makeRedirectUrl(cobaltUrl, filename) {
    const encoded = Buffer.from(cobaltUrl).toString('base64');
    return `/api/video/redirect?url=${encodeURIComponent(encoded)}&filename=${encodeURIComponent(filename)}`;
  }

  // Determine requested height
  const requestedHeight = (() => {
    if (!quality || quality === 'best' || quality === 'Best') return 720;
    const h = parseInt(String(quality).replace(/p$/i, ''));
    return isNaN(h) ? 720 : Math.min(h, 720);
  })();

  // ── STRATEGY ──────────────────────────────────────────────────────────────
  // YouTube combined streams top out at 360p. 480p/720p are DASH streams
  // (separate video-only + audio-only) that need ffmpeg to merge.
  //
  // Cobalt public instances are ALL currently broken for YouTube (they either
  // return 0-byte tunnels, timeout, or require YouTube login). Skipping Cobalt
  // for YouTube entirely — it adds 60s of timeout with zero chance of success.
  //
  // YouTube 480p/720p → yt-dlp extracts DASH URLs → ffmpeg merges on server → /merge
  // YouTube 360p      → yt-dlp combined stream → /stream pipe
  // Non-YouTube       → yt-dlp combined stream → /stream, Cobalt as last resort

  const needsMergeOnYT = isYouTube && requestedHeight > 360;

  // ── PATH A: YouTube 480p / 720p — yt-dlp DASH + ffmpeg merge ─────────────
  // Cobalt is completely bypassed for YouTube — all public instances are broken.
  if (needsMergeOnYT && !fallback) {
    try {
      const fmtMerge = `bestvideo[height<=${requestedHeight}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${requestedHeight}]+bestaudio/best[height<=${requestedHeight}]`;
      console.log(`🚀 [download] YouTube ${requestedHeight}p → yt-dlp DASH merge: fmt="${fmtMerge}"`);
      const [mergeArgs, titleArgs] = await Promise.all([
        ytArgs(cleanUrl, ['--get-url', '-f', fmtMerge]),
        ytArgs(cleanUrl, ['--print', 'title', '--skip-download']),
      ]);
      const [urlResult, titleResult] = await Promise.allSettled([
        execFileAsync(YTDLP, mergeArgs, { timeout: 25000 }),
        execFileAsync(YTDLP, titleArgs, { timeout: 15000 }),
      ]);
      if (urlResult.status === 'fulfilled') {
        const urls = urlResult.value.stdout.trim().split('\n').filter(Boolean);
        const title = titleResult.status === 'fulfilled' ? safeFilename(titleResult.value.stdout.trim(), 'video') : 'video';
        if (urls.length >= 2) {
          // Two DASH streams — ffmpeg merges and pipes to browser via /merge
          const videoEncoded = Buffer.from(urls[0]).toString('base64');
          const audioEncoded = Buffer.from(urls[1]).toString('base64');
          const mergeUrl = `/api/video/merge?video=${encodeURIComponent(videoEncoded)}&audio=${encodeURIComponent(audioEncoded)}&filename=${encodeURIComponent(title + '.mp4')}`;
          console.log(`✅ [download] yt-dlp DASH → /merge (${requestedHeight}p)`);
          return res.json({ success: true, redirectUrl: mergeUrl, title, isCobalt: false });
        } else if (urls.length === 1 && urls[0]) {
          // Rare: yt-dlp found a single combined stream at the requested height
          const finalUrl = makeStreamUrl(urls[0], `${title}.mp4`);
          console.log(`✅ [download] yt-dlp single stream for ${requestedHeight}p → /stream`);
          return res.json({ success: true, redirectUrl: finalUrl, title, isCobalt: false });
        }
      }
      throw urlResult.reason || new Error('yt-dlp returned no URLs');
    } catch (mergeErr) {
      console.warn(`⚠️ [download] yt-dlp DASH merge failed for ${requestedHeight}p: ${mergeErr.message?.slice(0, 100)}`);
      console.log(`[download] Falling through to best combined stream`);
    }
  }

  // ── PATH B: yt-dlp combined stream → piped through /stream ───────────────
  // googlevideo URLs are IP-signed to the Render server, so the server MUST
  // pipe the bytes — a 302 redirect to the browser would get a 403.
  if (!fallback) {
    try {
      let fmtSelector;
      if (formatId && !formatId.startsWith('cobalt-')) {
        fmtSelector = formatId;
      } else {
        // Combined-only (audio+video in one file) — avoids server-side ffmpeg merge.
        // On YouTube this resolves to format 18 (360p). On other platforms it can be higher.
        fmtSelector = `best[height<=${requestedHeight}][acodec!=none][vcodec!=none]/best[acodec!=none][vcodec!=none]`;
      }

      console.log(`🚀 [download] yt-dlp combined → /stream pipe: fmt="${fmtSelector}"`);
      const [dlArgs, dlTitleArgs] = await Promise.all([
        ytArgs(cleanUrl, ['--get-url', '-f', fmtSelector]),
        ytArgs(cleanUrl, ['--print', 'title', '--skip-download']),
      ]);
      const [urlResult, titleResult] = await Promise.allSettled([
        execFileAsync(YTDLP, dlArgs, { timeout: 25000 }),
        execFileAsync(YTDLP, dlTitleArgs, { timeout: 15000 }),
      ]);

      if (urlResult.status === 'fulfilled') {
        const directUrl = urlResult.value.stdout.trim().split('\n')[0];
        if (directUrl) {
          const title = titleResult.status === 'fulfilled'
            ? safeFilename(titleResult.value.stdout.trim(), 'video')
            : 'video';
          // All URLs from yt-dlp must go through /stream — even non-Google ones,
          // because they may also have signed/IP-bound tokens.
          const finalUrl = makeStreamUrl(directUrl, `${title}.mp4`);
          const note = needsMergeOnYT ? ' (Cobalt unavailable — best available quality)' : '';
          console.log(`✅ [download] yt-dlp${note} → /stream pipe: ${directUrl.slice(0, 60)}...`);
          return res.json({ success: true, redirectUrl: finalUrl, title, isCobalt: false });
        }
      }
      throw urlResult.reason || new Error('yt-dlp returned no URL');
    } catch (ytErr) {
      console.warn(`⚠️ [download] yt-dlp failed: ${ytErr.message?.slice(0, 150)}`);
    }
  }

  // ── PATH C: last-resort Cobalt (non-YouTube only) ────────────────────────
  // Cobalt is broken for YouTube — skip it entirely. Only try for other platforms.
  if (!isYouTube) {
    try {
      const cobaltQuality = getCobaltQuality(quality);
      console.log(`🔄 [download] Last-resort Cobalt: quality=${cobaltQuality}`);
      const cobaltData = await fetchFromCobalt(safeUrl, { videoQuality: cobaltQuality, downloadMode: 'auto' });
      if (cobaltData?.url) {
        const title = cobaltData.filename ? cobaltData.filename.replace(/\.[^/.]+$/, '') : 'video';
        const ext = cobaltData.ext || 'mp4';
        console.log(`✅ [download] Last-resort Cobalt → 302 redirect`);
        return res.json({ success: true, redirectUrl: makeRedirectUrl(cobaltData.url, `${title}.${ext}`), title, isCobalt: true });
      }
    } catch (cobaltErr) {
      console.error(`❌ [download] Cobalt also failed: ${cobaltErr.message?.slice(0, 100)}`);
    }
  }

  if (!res.headersSent) res.status(500).json({ error: 'Failed to download this video. The platform may be temporarily unavailable.' });
});

// ── POST /api/video/audio ─────────────────────────────────────────────────────
router.all('/audio', downloadLimiter, async (req, res) => {
  const rawUrl = sanitizeUrl(req.body?.url || req.query?.url);
  if (!rawUrl) return res.status(400).json({ error: 'Invalid URL' });

  // Same as /download — tunnel URLs must never be cached
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');

  const safeUrl = normalizeVideoUrl(rawUrl);
  const format  = ['mp3','wav','ogg','aac','flac','m4a','opus'].includes(req.method === 'POST' ? req.body?.format : req.query?.format)  ? (req.method === 'POST' ? req.body.format : req.query.format)  : 'mp3';
  const quality = ['0','128','192','256','320'].includes(req.method === 'POST' ? req.body?.quality : req.query?.quality) ? (req.method === 'POST' ? req.body.quality : req.query.quality) : '192';
  const { formatId, fallback } = req.method === 'POST' ? req.body : req.query;

  // Audio trimming has been disabled on server to preserve resources
  const startTime = req.method === 'POST' ? req.body?.startTime : req.query?.startTime;
  const endTime   = req.method === 'POST' ? req.body?.endTime   : req.query?.endTime;
  const parsedStart = (startTime !== undefined && startTime !== null && startTime !== '') ? parseFloat(startTime) : 0;
  const parsedEnd   = (endTime   !== undefined && endTime   !== null && endTime   !== '') ? parseFloat(endTime)   : undefined;
  const isTrimming = parsedStart > 0 || parsedEnd !== undefined;

  if (isTrimming) {
    return res.status(400).json({ error: 'Audio trimming has been disabled to protect server performance. Please download the full audio directly.' });
  }

  // ── URL routing helpers ────────────────────────────────────────────────────
  // googlevideo URLs are IP-signed — must pipe through /stream (server fetches).
  // Cobalt tunnel URLs have no IP binding — browser can hit them via /redirect.
  function makeStreamUrl(googleUrl, filename) {
    const encoded = Buffer.from(googleUrl).toString('base64');
    return `/api/video/stream?url=${encodeURIComponent(encoded)}&filename=${encodeURIComponent(filename)}`;
  }
  function makeRedirectUrlAudio(cobaltUrl, filename) {
    const encoded = Buffer.from(cobaltUrl).toString('base64');
    return `/api/video/redirect?url=${encodeURIComponent(encoded)}&filename=${encodeURIComponent(filename)}`;
  }

  // ── STRATEGY: yt-dlp direct URL first (proven reliable), Cobalt as fallback.
  const cleanUrl = stripPlaylistParams(safeUrl);

  // 1. PRIMARY: yt-dlp direct audio stream — piped through /stream (IP-signed URL)
  if (!fallback) {
    try {
      console.log(`🚀 [audio] yt-dlp primary: bestaudio`);
      const [audioUrlArgs, audioTitleArgs] = await Promise.all([
        ytArgs(cleanUrl, ['--get-url', '-f', 'bestaudio/best']),
        ytArgs(cleanUrl, ['--print', 'title', '--skip-download']),
      ]);
      const [urlResult, titleResult] = await Promise.allSettled([
        execFileAsync(YTDLP, audioUrlArgs, { timeout: 25000 }),
        execFileAsync(YTDLP, audioTitleArgs, { timeout: 15000 }),
      ]);

      if (urlResult.status === 'fulfilled') {
        const directUrl = urlResult.value.stdout.trim().split('\n')[0];
        if (directUrl) {
          const title = titleResult.status === 'fulfilled'
            ? safeFilename(titleResult.value.stdout.trim(), 'audio')
            : 'audio';
          // All yt-dlp URLs go via /stream — they are IP-signed to the server's IP
          const finalUrl = makeStreamUrl(directUrl, `${title}.m4a`);
          console.log(`✅ [audio] yt-dlp → /stream pipe: ${directUrl.slice(0, 60)}...`);
          return res.json({ success: true, redirectUrl: finalUrl, title, ext: 'm4a', isCobalt: false });
        }
      }
      throw urlResult.reason || new Error('yt-dlp returned no audio URL');
    } catch (ytErr) {
      console.warn(`⚠️ [audio] yt-dlp primary failed: ${ytErr.message?.slice(0, 150)}`);
    }
  }

  // 2. FALLBACK: Cobalt audio bypass → 302 redirect (no IP binding)
  try {
    console.log(`🔄 [audio] Trying Cobalt fallback: format=${format}`);
    const cobaltData = await fetchFromCobalt(safeUrl, { downloadMode: 'audio', audioFormat: format });
    if (cobaltData && cobaltData.url) {
      const title = cobaltData.filename ? cobaltData.filename.replace(/\.[^/.]+$/, '') : 'audio';
      const ext = cobaltData.ext || format;
      console.log(`✅ [audio] Cobalt fallback success → 302 redirect`);
      return res.json({ success: true, redirectUrl: makeRedirectUrlAudio(cobaltData.url, `${title}.${ext}`), title, ext, isCobalt: true });
    }
  } catch (cobaltErr) {
    console.error(`❌ [audio] Cobalt fallback failed: ${cobaltErr.message?.slice(0, 150)}`);
  }

  if (!res.headersSent) res.status(500).json({ error: 'Failed to extract audio from this link.' });
});

// ── POST /api/video/clip ──────────────────────────────────────────────────────
router.post('/clip', downloadLimiter, async (req, res) => {
  return res.status(400).json({ error: 'Video clipping has been disabled to protect server performance. Please download the full video directly.' });
});

// ── POST /api/video/subtitles ─────────────────────────────────────────────────
router.post('/subtitles', infoLimiter, async (req, res) => {
  const safeUrl = sanitizeUrl(req.body?.url);
  if (!safeUrl) return res.status(400).json({ error: 'Invalid URL' });

  const lang   = (req.body?.lang || 'en').replace(/[^a-zA-Z-]/g, '').slice(0, 10);
  const format = ['srt', 'vtt', 'ass', 'json3'].includes(req.body?.format) ? req.body.format : 'srt';

  const tmpBase = join(tmpdir(), `flashsub_${Date.now()}`);

  try {
    await execFileAsync(YTDLP, await ytArgs(safeUrl, [
      '--skip-download',
      '--write-subs',
      '--write-auto-subs',
      '--sub-langs', lang,
      '--sub-format', format,
      '--convert-subs', format,
      '-o', tmpBase,
    ]), { timeout: 30000 });

    const files = await readdir(tmpdir());
    const subFile = files.find(f =>
      f.startsWith(`flashsub_`) && f.includes(`.${lang}.`) && f.endsWith(`.${format}`)
    ) || files.find(f =>
      f.startsWith(`flashsub_`) && f.endsWith(`.${format}`)
    );

    if (!subFile) {
      return res.status(404).json({ error: `No ${lang} subtitles found for this video.` });
    }

    const content = await readFile(join(tmpdir(), subFile), 'utf-8');
    await unlink(join(tmpdir(), subFile)).catch(() => {});

    let filename = `subtitles_${lang}.${format}`;
    try {
      const { stdout } = await execFileAsync(YTDLP, await ytArgs(safeUrl, [
        '--get-title', '--skip-download',
      ]), { timeout: 10000 });
      const title = safeFilename(stdout.trim(), 'subtitles');
      filename = `${title}_${lang}.${format}`;
    } catch { /* use default */ }

    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('X-Filename', encodeURIComponent(filename));
    res.send(content);
  } catch (err) {
    console.error('[video/subtitles]', err.message?.slice(0, 200));
    res.status(500).json({ error: 'Could not download subtitles. They may not be available for this video.' });
  }
});

// ── POST /api/video/probe ─────────────────────────────────────────────────────
router.post('/probe', infoLimiter, async (req, res) => {
  const safeUrl = sanitizeUrl(req.body?.url);
  if (!safeUrl) return res.status(400).json({ error: 'Invalid URL' });

  try {
    const { stdout: streamUrl } = await execFileAsync(YTDLP, await ytArgs(safeUrl, [
      '--get-url', '-f', 'best[ext=mp4]/best',
    ]), { timeout: 20000 });

    const directUrl = streamUrl.trim().split('\n')[0];
    if (!directUrl) throw new Error('Could not get stream URL');

    const { stdout: probeOut } = await execFileAsync(FFPROBE, [
      '-v', 'quiet',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      directUrl,
    ], { timeout: 20000 });

    res.json(JSON.parse(probeOut));
  } catch (err) {
    console.error('[video/probe]', err.message?.slice(0, 200));
    console.log('[video/probe] YTDLP probe failed, trying Cobalt bypass fallback...');
    try {
      const cobaltData = await fetchFromCobalt(safeUrl, { videoQuality: '1080' });
      const directUrl = cobaltData.url;
      
      const { stdout: probeOut } = await execFileAsync(FFPROBE, [
        '-v', 'quiet',
        '-print_format', 'json',
        '-show_format',
        '-show_streams',
        directUrl,
      ], { timeout: 20000 });
      
      res.json(JSON.parse(probeOut));
    } catch (cobaltErr) {
      console.error('[video/probe] Cobalt bypass fallback also failed:', cobaltErr.message);
      res.status(500).json({ error: 'Could not probe video. ' + fmtError(err) });
    }
  }
});

// ── POST /api/video/thumbnail-proxy ──────────────────────────────────────────
router.post('/thumbnail-proxy', async (req, res) => {
  const safeUrl = sanitizeUrl(req.body?.thumbnailUrl);
  if (!safeUrl) return res.status(400).json({ error: 'Invalid URL' });

  try {
    const response = await fetch(safeUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FlashTools/1.0)' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const ct = response.headers.get('content-type') || 'image/jpeg';
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Access-Control-Allow-Origin', '*');
    const buf = await response.arrayBuffer();
    res.send(Buffer.from(buf));
  } catch {
    res.status(500).json({ error: 'Could not proxy thumbnail' });
  }
});

// ── GET /api/video/merge ──────────────────────────────────────────────────────
// Merges separate video + audio DASH streams on the server using ffmpeg and pipes
// the result to the browser. Used when Cobalt is unavailable for YouTube 720p/480p.
// Both stream URLs must be base64-encoded googlevideo.com URLs.
router.get('/merge', downloadLimiter, async (req, res) => {
  let videoUrl, audioUrl;
  try {
    if (!req.query?.video || !req.query?.audio) return res.status(400).json({ error: 'Missing video or audio param' });
    videoUrl = Buffer.from(String(req.query.video), 'base64').toString('utf-8');
    audioUrl = Buffer.from(String(req.query.audio), 'base64').toString('utf-8');
    new URL(videoUrl); new URL(audioUrl); // validate
  } catch {
    return res.status(400).json({ error: 'Invalid stream URLs' });
  }

  const filename = req.query?.filename ? String(req.query.filename) : 'video.mp4';

  try {
    // Use ffmpeg to read video+audio streams from network URLs and mux into mp4.
    // -movflags frag_keyframe+empty_moov: write streamable fragmented mp4 to stdout.
    // No temp files, no disk I/O — pure pipe.
    const { spawn } = await import('child_process');

    const args = [
      '-loglevel', 'error',
      '-i', videoUrl,
      '-i', audioUrl,
      '-c:v', 'copy',
      '-c:a', 'copy',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      '-f', 'mp4',
      'pipe:1',
    ];

    console.log(`🎬 [merge] Starting ffmpeg merge → ${filename}`);
    const ff = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });

    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Filename', encodeURIComponent(filename));

    ff.stdout.pipe(res);

    let ffErr = '';
    ff.stderr.on('data', d => { ffErr += d.toString(); });

    ff.on('error', err => {
      console.error('[merge] ffmpeg spawn error:', err.message);
      if (!res.headersSent) res.status(500).json({ error: 'ffmpeg not available' });
    });

    ff.on('close', code => {
      if (code !== 0) {
        console.error(`[merge] ffmpeg exited ${code}: ${ffErr.slice(0, 200)}`);
      } else {
        console.log(`✅ [merge] ffmpeg finished: ${filename}`);
      }
    });

    req.on('close', () => { ff.kill('SIGKILL'); });
  } catch (err) {
    console.error('[merge] error:', err.message);
    if (!res.headersSent) res.status(500).json({ error: 'Merge failed: ' + err.message });
  }
});

// ── GET /api/video/stream ─────────────────────────────────────────────────────
// Pipes the CDN response (Cobalt tunnel or googlevideo.com) to the browser.
// Sets Content-Disposition: attachment so the browser saves it as a file.
// The file bytes go Cobalt/Google → Render network → browser (piped, not buffered).
// No disk I/O, no CPU processing — pure byte pipe.
router.get('/stream', async (req, res) => {
  let targetUrl;
  try {
    const encoded = req.query?.url;
    if (!encoded) return res.status(400).json({ error: 'Missing url' });
    // Express auto-decodes %XX in query params, so encoded is already plain base64
    targetUrl = Buffer.from(String(encoded), 'base64').toString('utf-8');
    const u = new URL(targetUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Bad protocol');
    // Only allow known CDN hosts — prevent open-proxy abuse
    // Include dynamic Cobalt instances that we fetched
    const dynamicHosts = DYNAMIC_COBALT_INSTANCES.map(inst => {
      try { return new URL(inst).hostname; } catch { return null; }
    }).filter(Boolean);

    const allowed = [
      // Google CDN — YouTube video/audio (IP-signed, must be fetched server-side)
      'googlevideo.com', 'googleusercontent.com',
      // Cobalt tunnel hosts
      'cobalt.tools',
      // Facebook CDN — all regional edge nodes use *.fna.fbcdn.net or *.fbcdn.net
      'fbcdn.net',
      // Vimeo CDN
      'vimeo.com',
      'vimeocdn.com',
      // Dailymotion CDN
      'dmcdn.net',
      'cdn.dmcloud.net',
      // Common video CDNs from other platforms that yt-dlp may return
      'video.twimg.com',           // Twitter/X
      'cdninstagram.com',          // Instagram (includes scontent.cdninstagram.com)
      'v.redd.it',                 // Reddit
      'redd.it',
      'vod.tiktok.com',            // TikTok
      'v19-webapp.tiktok.com',
      'v19-webapp.us.tiktok.com',
      'uscdn.twitchsvc.net',       // Twitch
      'cloudfront.net',            // AWS CloudFront (Twitch VODs, Streamable, many others)
      'akamaized.net',             // Akamai CDN (used by many platforms)
      'cdn.discordapp.com',
      'i.imgur.com',
      ...dynamicHosts
    ];
    if (!allowed.some(h => u.hostname === h || u.hostname.endsWith('.' + h))) {
      return res.status(403).json({ error: 'Host not allowed' });
    }
  } catch {
    return res.status(400).json({ error: 'Invalid url' });
  }

  const filename = req.query?.filename
    ? String(req.query.filename)
    : 'download';

  try {
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    };
    if (targetUrl.includes('googlevideo.com') || targetUrl.includes('googleusercontent.com')) {
      headers['Referer'] = 'https://www.youtube.com/';
    }
    if (targetUrl.includes('fbcdn.net')) {
      headers['Referer'] = 'https://www.facebook.com/';
    }
    if (targetUrl.includes('twimg.com')) {
      headers['Referer'] = 'https://twitter.com/';
    }
    if (targetUrl.includes('cdninstagram.com')) {
      headers['Referer'] = 'https://www.instagram.com/';
    }
    if (targetUrl.includes('vimeo.com') || targetUrl.includes('vimeocdn.com')) {
      headers['Referer'] = 'https://vimeo.com/';
    }
    if (targetUrl.includes('dmcdn.net') || targetUrl.includes('dmcloud.net')) {
      headers['Referer'] = 'https://www.dailymotion.com/';
    }
    if (targetUrl.includes('twitchsvc.net') || targetUrl.includes('twitch.tv')) {
      headers['Referer'] = 'https://www.twitch.tv/';
    }

    const upstream = await fetch(targetUrl, {
      headers,
      // No timeout on stream — large files take many minutes to download
    });

    if (!upstream.ok) {
      return res.status(502).json({ error: `CDN returned ${upstream.status}` });
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const contentLength = upstream.headers.get('content-length');

    // Guard: refuse to pipe if the CDN explicitly says there's no content,
    // or if the content-type is JSON/HTML (error page from an expired tunnel).
    if (contentLength !== null && parseInt(contentLength) === 0) {
      return res.status(502).json({ error: 'CDN returned an empty response (tunnel may have expired). Please try downloading again.' });
    }
    if (contentType.includes('text/html') || contentType.includes('application/json')) {
      return res.status(502).json({ error: 'CDN returned an error page instead of the file (tunnel may have expired). Please try again.' });
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Filename');
    res.setHeader('X-Filename', encodeURIComponent(filename));
    if (contentLength) res.setHeader('Content-Length', contentLength);

    // Pipe the stream — no buffering, no disk, pure relay
    const nodeStream = Readable.fromWeb(upstream.body);
    req.on('close', () => { nodeStream.destroy(); });
    nodeStream.pipe(res);
  } catch (err) {
    console.error('[video/stream] error:', err.message?.slice(0, 200));
    if (!res.headersSent) res.status(500).json({ error: 'Stream failed' });
  }
});

// ── GET /api/video/cobalt-instances ───────────────────────────────────────────
router.get('/cobalt-instances', async (req, res) => {
  try {
    await refreshCobaltInstances().catch(() => {});
    res.json({ instances: DYNAMIC_COBALT_INSTANCES });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/video/redirect ───────────────────────────────────────────────────
// Zero-bandwidth redirect: browser follows 302 to the direct CDN URL and
// downloads straight from Google/Cobalt — no bytes pass through this server.
// Usage: GET /api/video/redirect?url=<base64url-encoded-cdn-url>&filename=<encoded-name>
router.get('/redirect', (req, res) => {
  let targetUrl;
  try {
    const encoded = req.query?.url;
    if (!encoded) return res.status(400).send('Missing url parameter');
    // Accept both base64url and plain URL (plain only from same-origin JS)
    targetUrl = Buffer.from(encoded, 'base64').toString('utf-8');
    // Basic validation: must be http/https
    const u = new URL(targetUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Bad protocol');
  } catch {
    return res.status(400).send('Invalid url parameter');
  }

  const filename = req.query?.filename
    ? decodeURIComponent(req.query.filename)
    : 'download';

  // Tell the browser to download with the given filename, then redirect.
  // The browser will follow the 302 to the Google/Cobalt CDN and save the file.
  // Must never be cached — Cobalt tunnel URLs are single-use and expire in ~60s.
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.redirect(302, targetUrl);
});

// ── GET /api/video/health ─────────────────────────────────────────────────────
router.get('/health', async (_req, res) => {
  const checks = {};

  try {
    const { stdout } = await execFileAsync(YTDLP, ['--version'], { timeout: 15000 });
    checks['yt-dlp'] = stdout.trim();
  } catch {
    checks['yt-dlp'] = 'NOT INSTALLED — run: pip install yt-dlp';
  }

  try {
    const { stdout, stderr } = await execFileAsync(FFMPEG, ['-version'], { timeout: 15000 });
    checks['ffmpeg'] = ((stdout || stderr || '').split('\n')[0] || 'installed').trim();
  } catch {
    checks['ffmpeg'] = 'NOT INSTALLED — run: apt install ffmpeg';
  }

  try {
    const { stdout, stderr } = await execFileAsync(FFPROBE, ['-version'], { timeout: 15000 });
    checks['ffprobe'] = ((stdout || stderr || '').split('\n')[0] || 'installed').trim();
  } catch {
    checks['ffprobe'] = 'NOT INSTALLED (part of ffmpeg package)';
  }

  const allOk = !Object.values(checks).some(v => v.includes('NOT INSTALLED'));
  res.status(allOk ? 200 : 503).json({ ok: allOk, tools: checks });
});

export default router;
