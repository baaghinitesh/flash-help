import fs from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_DIR = path.resolve(__dirname, '../bin');

async function run() {
  console.log('🏁 Starting setup-tools script...');
  console.log(`📂 Target directory: ${BIN_DIR}`);

  // Create bin directory if it doesn't exist
  if (!existsSync(BIN_DIR)) {
    await fs.mkdir(BIN_DIR, { recursive: true });
    console.log('✅ Created bin directory.');
  }

  const isWin = process.platform === 'win32';
  const binaryName = isWin ? 'yt-dlp.exe' : 'yt-dlp';
  const destPath = path.join(BIN_DIR, binaryName);
  
  // Use zipapp for linux/mac (pure python, shebang-activated, highly compatible)
  // Use exe for windows
  const url = isWin 
    ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'
    : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';

  console.log(`📥 Downloading yt-dlp from: ${url}`);
  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to download yt-dlp: HTTP ${response.status} ${response.statusText}`);
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    await fs.writeFile(destPath, buffer);
    console.log(`✅ Downloaded yt-dlp to: ${destPath} (${(buffer.length / 1024 / 1024).toFixed(2)} MB)`);

    if (!isWin) {
      console.log('🔑 Setting executable permissions (chmod +x)...');
      await fs.chmod(destPath, 0o755);
      console.log('✅ Permissions set.');
    }

    // ── Dry Run Validation ───────────────────────────────────────────────────
    console.log('🔍 Validating yt-dlp installation...');
    try {
      const { stdout } = await execFileAsync(destPath, ['--version'], { timeout: 10000 });
      console.log(`🎉 Success! yt-dlp version: ${stdout.trim()}`);

      // Self-update to catch the latest YouTube bot-detection bypasses
      console.log('🔄 Checking for yt-dlp updates...');
      try {
        const { stdout: upOut } = await execFileAsync(destPath, ['-U'], { timeout: 60000 });
        console.log(`✅ yt-dlp update check: ${(upOut || 'up to date').trim().split('\n')[0]}`);
      } catch (updErr) {
        // Update failure is non-fatal — we still have the downloaded binary
        console.warn(`⚠️  yt-dlp self-update skipped: ${updErr.message?.slice(0, 100)}`);
      }
    } catch (execErr) {
      console.warn(`⚠️  Direct execution failed: ${execErr.message}`);
      
      // If direct shebang execution failed on Unix, let's try python3 shebang runner
      if (!isWin) {
        console.log('🔄 Attempting fallback execution via python3...');
        try {
          const { stdout, stderr } = await execFileAsync('python3', [destPath, '--version'], { timeout: 10000 });
          console.log(`🎉 Success! yt-dlp version (via python3): ${stdout.trim()}`);
          console.log('💡 Note: Binary will be run using python3 environment.');
        } catch (pyErr) {
          console.error(`❌ Fallback execution via python3 also failed: ${pyErr.message}`);
          throw pyErr;
        }
      } else {
        throw execErr;
      }
    }
  } catch (err) {
    console.error('❌ Error during setup-tools execution:', err);
    process.exit(1);
  }
}

run();
