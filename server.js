import 'dotenv/config';
import { createServer } from 'http';
import express from 'express';
import cors from 'cors';
import { Server as SocketIOServer } from 'socket.io';
import { connectDB } from './config/db.js';
import sitesRouter from './routes/sites.js';
import scraperRouter from './routes/scraper.js';
import videoRouter from './routes/video.js';
import chatRouter from './routes/chat.js';
import { warmUpPoToken } from './services/poToken.js';

// ── Inject tool paths so yt-dlp and ffmpeg are always findable ────────────────
// These are added to PATH so spawn/execFile can find them by name on any OS.
const EXTRA_PATHS = [
  // Windows: yt-dlp installed via pip
  'C:\\Users\\baagh\\AppData\\Roaming\\Python\\Python313\\Scripts',
  // Windows: ffmpeg installed via winget
  'C:\\Users\\baagh\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1.1-full_build\\bin',
  // Linux/Mac common paths (no-op if they don't exist)
  '/usr/local/bin',
  '/usr/bin',
  '/opt/homebrew/bin',
  // Linux: pip --user installs go here (Render free tier)
  '/root/.local/bin',
  '/home/render/.local/bin',
  `${process.env.HOME || '/root'}/.local/bin`,
  // Deno runtime (installed by startCommand for yt-dlp JS challenge solving)
  `${process.env.HOME || '/root'}/.deno/bin`,
  `${process.env.DENO_INSTALL || '/root/.deno'}/bin`,
];
const sep = process.platform === 'win32' ? ';' : ':';
process.env.PATH = [...EXTRA_PATHS, process.env.PATH || ''].join(sep);

const app = express();
const httpServer = createServer(app);
const PORT = process.env.PORT || 4000;

const ALLOWED_ORIGINS = [
  process.env.FRONTEND_URL || 'https://flash.launchyourconcept.com',
  // Allow local dev regardless of environment
  'http://localhost:5173',
  'http://localhost:4173', // vite preview
];

// ── Middleware ────────────────────────────────────────────────────────────────
app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (curl, Postman, server-to-server)
    if (!origin) return callback(null, true);
    
    // Allow any localhost/127.0.0.1 port for local development
    const isLocalhost = /^http:\/\/localhost(:\d+)?$/.test(origin) || /^http:\/\/127\.0\.0\.1(:\d+)?$/.test(origin);
    
    if (ALLOWED_ORIGINS.includes(origin) || isLocalhost) {
      return callback(null, true);
    }
    callback(new Error(`CORS: origin ${origin} not allowed`));
  },
  methods: ['GET', 'POST', 'DELETE'],
  allowedHeaders: ['Content-Type'],
}));
app.use(express.json({ limit: '3mb' }));
app.use(express.urlencoded({ extended: true, limit: '3mb' }));
app.set('trust proxy', 1);

// ── REST Routes ───────────────────────────────────────────────────────────────
app.use('/api/sites', sitesRouter);
app.use('/api/scraper', scraperRouter);
app.use('/api/video', videoRouter);
app.use('/api/chat', chatRouter);

// ── Published site viewer: GET /s/:slug ──────────────────────────────────────
import { Site } from './models/Site.js';

app.get('/s/:slug', async (req, res) => {
  try {
    const site = await Site.findOne({ slug: req.params.slug });
    if (!site) {
      return res.status(404).send(`<!DOCTYPE html><html><head><title>Not Found</title>
<style>body{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#0f172a;color:#e2e8f0;}
.box{text-align:center;padding:2rem;}.icon{font-size:4rem;margin-bottom:1rem;}h1{font-size:1.5rem;font-weight:800;margin-bottom:.5rem;}p{color:#94a3b8;}</style>
</head><body><div class="box"><div class="icon">🔗</div><h1>Link Expired or Not Found</h1>
<p>This shared page has expired or the link is invalid.</p></div></body></html>`);
    }
    // Increment view count (fire-and-forget)
    Site.updateOne({ _id: site._id }, { $inc: { views: 1 } }).catch(() => {});
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.send(site.html);
  } catch (err) {
    console.error('Site viewer error:', err);
    res.status(500).send('Server error.');
  }
});

// Health check
app.get('/health', (_, res) => res.json({ status: 'ok', ts: Date.now() }));

// ── Socket.io — P2P File Drop Signaling ──────────────────────────────────────
const io = new SocketIOServer(httpServer, {
  cors: { origin: ALLOWED_ORIGINS, methods: ['GET', 'POST'] },
  pingTimeout: 60000,
  pingInterval: 25000,
});

// rooms: Map<roomCode, Set<socketId>>
const rooms = new Map();
// socketToRoom: Map<socketId, roomCode>
const socketToRoom = new Map();

io.on('connection', (socket) => {
  // ── Join a room by code ──────────────────────────────────────────────────
  socket.on('join-room', ({ roomCode, peerId, deviceName }) => {
    if (!roomCode || typeof roomCode !== 'string') return;
    const code = roomCode.toUpperCase().trim().slice(0, 8);

    // Leave any existing room
    const prevRoom = socketToRoom.get(socket.id);
    if (prevRoom) {
      const prevSet = rooms.get(prevRoom);
      if (prevSet) { prevSet.delete(socket.id); if (prevSet.size === 0) rooms.delete(prevRoom); }
      socket.leave(prevRoom);
      socketToRoom.delete(socket.id);
    }

    if (!rooms.has(code)) rooms.set(code, new Set());
    const room = rooms.get(code);

    if (room.size >= 10) {
      socket.emit('room-full', { message: 'Room is full (max 10 peers).' });
      return;
    }

    room.add(socket.id);
    socketToRoom.set(socket.id, code);
    socket.join(code);

    // Tell the new peer about existing peers
    const existingPeers = [...room].filter(id => id !== socket.id);
    socket.emit('room-joined', { roomCode: code, peers: existingPeers, yourId: socket.id });

    // Tell existing peers about the new peer
    socket.to(code).emit('peer-joined', { peerId: socket.id, deviceName: deviceName || 'Unknown Device' });
  });

  // ── WebRTC signaling relay ───────────────────────────────────────────────
  socket.on('offer', ({ to, offer }) => {
    io.to(to).emit('offer', { from: socket.id, offer });
  });

  socket.on('answer', ({ to, answer }) => {
    io.to(to).emit('answer', { from: socket.id, answer });
  });

  socket.on('ice-candidate', ({ to, candidate }) => {
    io.to(to).emit('ice-candidate', { from: socket.id, candidate });
  });

  // ── File transfer metadata (not the file itself) ─────────────────────────
  socket.on('file-meta', ({ to, meta }) => {
    io.to(to).emit('file-meta', { from: socket.id, meta });
  });

  socket.on('file-accepted', ({ to }) => {
    io.to(to).emit('file-accepted', { from: socket.id });
  });

  socket.on('file-rejected', ({ to }) => {
    io.to(to).emit('file-rejected', { from: socket.id });
  });

  // ── Disconnect cleanup ───────────────────────────────────────────────────
  socket.on('disconnect', () => {
    const code = socketToRoom.get(socket.id);
    if (code) {
      const room = rooms.get(code);
      if (room) {
        room.delete(socket.id);
        if (room.size === 0) rooms.delete(code);
      }
      socket.to(code).emit('peer-left', { peerId: socket.id });
      socketToRoom.delete(socket.id);
    }
  });
});

// ── Self-ping keep-alive (prevents Render free tier from sleeping) ────────────
// Pings /health every 14 minutes. Render sleeps after 15 min of inactivity,
// so this keeps the server warm even when no users are online.
const KEEP_ALIVE_URL = process.env.SELF_URL;
const KEEP_ALIVE_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

function startKeepAlive() {
  if (!KEEP_ALIVE_URL) {
    console.log('⚠️  SELF_URL not set — keep-alive ping disabled');
    return;
  }
  setInterval(async () => {
    try {
      const res = await fetch(`${KEEP_ALIVE_URL}/health`);
      console.log(`🏓 Keep-alive ping → ${res.status}`);
    } catch (err) {
      console.warn('⚠️  Keep-alive ping failed:', err.message);
    }
  }, KEEP_ALIVE_INTERVAL_MS);
  console.log(`🏓 Keep-alive ping active (every 5 min) → ${KEEP_ALIVE_URL}/health`);
}

// ── Tool check at startup ─────────────────────────────────────────────────────
async function logToolStatus() {
  const { execFile } = await import('child_process');
  const { resolve, dirname } = await import('path');
  const { existsSync } = await import('fs');
  const { fileURLToPath } = await import('url');
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const BIN_DIR = resolve(__dirname, '../bin');

  const check = (cmd, args = ['--version']) => new Promise(resolve => {
    execFile(cmd, args, { timeout: 15000 }, (err, stdout, stderr) => {
      const out = (stdout || stderr || '').trim().split('\n')[0];
      resolve(err ? `❌ (${err.code}) ${err.message?.slice(0,120)}` : `✅ ${out}`);
    });
  });

  // Dynamic yt-dlp resolution (same logic as video.js)
  const isWin = process.platform === 'win32';
  const localBinary = resolve(BIN_DIR, isWin ? 'yt-dlp.exe' : 'yt-dlp');
  let ytdlpPath = 'yt-dlp';
  if (existsSync(localBinary)) {
    ytdlpPath = localBinary;
  } else if (process.platform === 'linux') {
    const HOME = process.env.HOME || '/root';
    const ytdlpCandidates = [
      `${HOME}/.local/bin/yt-dlp`,
      '/usr/local/bin/yt-dlp',
      '/usr/bin/yt-dlp',
    ];
    for (const p of ytdlpCandidates) {
      if (existsSync(p)) { ytdlpPath = p; break; }
    }
  }

  const [ytdlp, ffmpeg, ffprobe] = await Promise.all([
    check(ytdlpPath),
    check(process.platform === 'linux' ? '/usr/bin/ffmpeg'  : (process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),  ['-version']),
    check(process.platform === 'linux' ? '/usr/bin/ffprobe' : (process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'), ['-version']),
  ]);
  console.log(`🎬 yt-dlp  : ${ytdlp}`);
  console.log(`🎬 yt-dlp📍: ${ytdlpPath}`);
  console.log(`🎬 ffmpeg  : ${ffmpeg}`);
  console.log(`🎬 ffprobe : ${ffprobe}`);
}

// ── Start ─────────────────────────────────────────────────────────────────────
connectDB().then(() => {
  httpServer.listen(PORT, () => {
    console.log(`🚀 FlashTools API running on http://localhost:${PORT}`);
    console.log(`🔌 Socket.io P2P signaling active`);
    console.log(`🛠  Platform: ${process.platform}`);
    logToolStatus().catch(() => {});
    startKeepAlive();
    // Pre-generate PO token so the first YouTube request doesn't pay the ~2s cost
    warmUpPoToken().catch(() => {});
  });
});
