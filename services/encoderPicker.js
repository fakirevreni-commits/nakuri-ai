const { execSync } = require('child_process');

const FFMPEG = 'C:\\Users\\hoca\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1.2-full_build\\bin\\ffmpeg.exe';

let cached = null;

function pickVideoEncoder() {
  if (cached) return cached;
  const candidates = [
    { name: 'hevc_nvenc', args: '-c:v hevc_nvenc' },
    { name: 'hevc_qsv', args: '-c:v hevc_qsv' },
    { name: 'libx265', args: '-c:v libx265 -preset veryfast' },
  ];
  for (const c of candidates) {
    try {
      execSync(`"${FFMPEG}" -hide_banner -loglevel error -f lavfi -i "color=c=black:s=64x64:r=5" -frames:v 1 ${c.args} -f null NUL`, { timeout: 20000, stdio: 'pipe' });
      cached = c;
      return c;
    } catch { /* try next */ }
  }
  cached = { name: 'libx265', args: '-c:v libx265 -preset veryfast' };
  return cached;
}

module.exports = { pickVideoEncoder };
