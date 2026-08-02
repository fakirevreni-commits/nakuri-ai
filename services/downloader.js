const { execSync, exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const scraper = require('./scraper');
const editor = require('./editor');
const security = require('./security');
const { pickVideoEncoder } = require('./encoderPicker');

const DOWNLOADS_DIR = path.join(__dirname, '..', 'downloads');
const FFMPEG = 'C:\\Users\\hoca\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1.2-full_build\\bin\\ffmpeg.exe';
const FFPROBE = 'C:\\Users\\hoca\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1.2-full_build\\bin\\ffprobe.exe';

const QUALITY_MAP = {
  '144': 'bestvideo[height<=144]+bestaudio/best[height<=144]',
  '360': 'bestvideo[height<=360]+bestaudio/best[height<=360]',
  '480': 'bestvideo[height<=480]+bestaudio/best[height<=480]',
  '720': 'bestvideo[height<=720]+bestaudio/best[height<=720]',
  '1080': 'bestvideo[height<=1080]+bestaudio/best[height<=1080]',
  '1440': 'bestvideo[height<=1440]+bestaudio/best[height<=1440]',
  '2160': 'bestvideo[height<=2160]+bestaudio/best[height<=2160]',
};

function findYtDlp() {
  const candidates = [
    'python -m yt_dlp',
    'python3 -m yt_dlp',
    'yt-dlp',
    'yt-dlp.exe',
  ];
  for (const c of candidates) {
    try {
      execSync(`${c} --version`, { timeout: 5000, stdio: 'pipe' });
      return c;
    } catch { /* try next */ }
  }
  return 'python -m yt_dlp';
}

const YT_DLP = findYtDlp();

const YT_AUTH_FLAGS = '--remote-components ejs:github --cookies-from-browser opera';

async function getInfo(url) {
  await security.assertSafeUrl(url);
  try {
    return await runYtDlpInfo(url);
  } catch (e1) {
    console.error('[getInfo] 1. deneme (yt-dlp) hatasi:', String(e1).slice(0, 300));
    try {
      return await runYtDlpInfo(url, true);
    } catch (e2) {
      console.error('[getInfo] 2. deneme (impersonate) hatasi:', String(e2).slice(0, 300));
      try {
        const sources = await scraper.findVideoUrl(url);
        if (sources.length > 0) {
          const directMp4 = sources.find(s => /\.mp4/i.test(s));
          return {
            title: path.basename((directMp4 || sources[0])).split('?')[0] || 'Video',
            duration: 0,
            thumbnail: '',
            formats: [{ height: 1080, ext: 'mp4', filesize: null }],
            directUrl: sources[0],
          };
        }
      } catch (e3) {
        console.error('[getInfo] 3. deneme (scraper) hatasi:', String(e3).slice(0, 300));
      }
      throw new Error('Bu siteden video alınamıyor. Site Cloudflare korumalı olabilir.');
    }
  }
}

function runYtDlpInfo(url, impersonate) {
  return new Promise((resolve, reject) => {
    let cmd = `${YT_DLP}`;
    if (impersonate) cmd += ' --extractor-args "generic:impersonate"';
    cmd += ` ${YT_AUTH_FLAGS} -j "${url}"`;
    exec(cmd, { timeout: 30000, maxBuffer: 5 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      try {
        const data = JSON.parse(stdout.trim().split('\n')[0]);
        const formats = [];
        for (const f of (data.formats || [])) {
          if (!f.height || f.vcodec === 'none' || !f.url) continue;
          const existing = formats.find(x => x.height === f.height);
          if (!existing) {
            formats.push({ height: f.height, ext: f.ext, filesize: f.filesize, url: f.url });
          } else if (existing.ext !== 'mp4' && f.ext === 'mp4') {
            existing.ext = f.ext;
            existing.filesize = f.filesize;
            existing.url = f.url;
          }
        }
        formats.sort((a, b) => b.height - a.height);
        resolve({
          title: data.title || 'Bilinmeyen Video',
          duration: data.duration || 0,
          thumbnail: data.thumbnail || '',
          formats,
          directUrl: formats[0] ? formats[0].url : null,
        });
      } catch {
        reject(new Error('Video bilgisi çözümlenemedi'));
      }
    });
  });
}

async function download(url, id, format, quality) {
  await security.assertSafeUrl(url);
  const result = await downloadRaw(url, id, format, quality);
  return finalize(result);
}

async function downloadRaw(url, id, format, quality) {
  await security.assertSafeUrl(url);
  if (!fs.existsSync(DOWNLOADS_DIR)) fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });

  const attempts = [
    () => runYtDlpDownload(url, id, format, quality),
    () => runYtDlpDownload(url, id, format, quality, false, true),
    () => runYtDlpDownload(url, id, format, quality, true, true),
    () => downloadDirect(url, id, format),
  ];

  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch {}
  }

  const sources = await scraper.findVideoUrl(url).catch(() => []);
  if (sources.length > 0) {
    for (const src of sources) {
      try { return await downloadDirect(src, id, format); } catch {}
    }
  }

  throw new Error('Video kaynağı bulunamadı');
}

const DIRECT_MEDIA_RE = /\.(mp4|webm|mkv|mov|avi|m4v|ts|m3u8|mp3)(\?|#|$)/i;

function formatSectionTime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

async function downloadSection(url, id, quality, startTime, endTime, isAudio) {
  await security.assertSafeUrl(url);
  const result = await downloadSectionRaw(url, id, quality, startTime, endTime, isAudio);
  return finalize(result);
}

async function downloadSectionRaw(url, id, quality, startTime, endTime, isAudio) {
  await security.assertSafeUrl(url);
  if (!fs.existsSync(DOWNLOADS_DIR)) fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });

  if (DIRECT_MEDIA_RE.test(url)) {
    try {
      return await editor.trimFromUrl(url, id, startTime, endTime, isAudio);
    } catch {}
  }

  const attempts = [
    () => runYtDlpSectionDownload(url, id, quality, startTime, endTime, isAudio),
    () => runYtDlpSectionDownload(url, id, quality, startTime, endTime, isAudio, true),
  ];

  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch {}
  }

  const sources = await scraper.findVideoUrl(url).catch(() => []);
  for (const src of sources) {
    if (DIRECT_MEDIA_RE.test(src)) {
      try {
        return await editor.trimFromUrl(src, id, startTime, endTime, isAudio);
      } catch {}
    }
  }

  throw new Error('Video bölümü indirilemedi');
}

function runYtDlpSectionDownload(url, id, quality, startTime, endTime, isAudio, noFormat) {
  return new Promise((resolve, reject) => {
    const ext = isAudio ? 'mp3' : 'mp4';
    const outputTemplate = path.join(DOWNLOADS_DIR, `${id}_%(title).50s.${ext}`);
    const section = `*${formatSectionTime(startTime)}-${formatSectionTime(endTime)}`;
    let cmd = `${YT_DLP}`;
    cmd += ` ${YT_AUTH_FLAGS}`;
    cmd += ` --download-sections "${section}" --force-keyframes-at-cuts --merge-output-format mp4`;
    cmd += ` -o "${outputTemplate}"`;

    if (isAudio) {
      cmd += ' -x --audio-format mp3 --audio-quality 0';
    } else if (noFormat) {
      cmd += ' -f bestvideo+bestaudio/best';
    } else {
      const qual = QUALITY_MAP[quality] || 'bestvideo+bestaudio/best';
      cmd += ` -f "${qual}"`;
    }

    cmd += ` "${url}"`;

    exec(cmd, { timeout: 600000, maxBuffer: 50 * 1024 * 1024 }, (err, stdout, stderr) => {
      const realFiles = () => fs.readdirSync(DOWNLOADS_DIR)
        .filter(f => f.startsWith(id) && !/\.(part|part-[^/]*)$/i.test(f))
        .filter(f => {
          try { return fs.statSync(path.join(DOWNLOADS_DIR, f)).size > 0; } catch { return false; }
        });
      let files = realFiles();
      if (files.length === 0 && !err) {
        setTimeout(() => {
          files = realFiles();
          if (files.length === 0) return reject(new Error('Dosya oluşturulamadı'));
          resolve(path.join(DOWNLOADS_DIR, files[0]));
        }, 2000);
        return;
      }
      if (files.length === 0) return reject(new Error(stderr || err.message));
      resolve(path.join(DOWNLOADS_DIR, files[0]));
    });
  });
}

function runYtDlpDownload(url, id, format, quality, impersonate, noFormat) {
  return new Promise((resolve, reject) => {
    const ext = format === 'mp3' ? 'mp3' : 'mp4';
    const outputTemplate = path.join(DOWNLOADS_DIR, `${id}_%(title).50s.${ext}`);
    let cmd = `${YT_DLP}`;
    if (impersonate) cmd += ' --extractor-args "generic:impersonate"';
    cmd += ` ${YT_AUTH_FLAGS} -o "${outputTemplate}"`;

    if (format === 'mp3') {
      cmd += ' -x --audio-format mp3 --audio-quality 0';
    } else if (noFormat) {
      cmd += ' -f "bestvideo[vcodec^=vp9]+bestaudio/bestvideo+bestaudio/best" --merge-output-format mp4';
    } else {
      const qual = QUALITY_MAP[quality] || 'bestvideo[vcodec^=vp9]+bestaudio/bestvideo+bestaudio/best';
      cmd += ` -f "${qual}" --merge-output-format mp4`;
    }

    cmd += ` "${url}"`;

    exec(cmd, { timeout: 600000, maxBuffer: 50 * 1024 * 1024 }, (err, stdout, stderr) => {
      const realFiles = () => fs.readdirSync(DOWNLOADS_DIR)
        .filter(f => f.startsWith(id) && !/\.(part|part-[^/]*)$/i.test(f))
        .filter(f => {
          try { return fs.statSync(path.join(DOWNLOADS_DIR, f)).size > 0; } catch { return false; }
        });
      let files = realFiles();
      if (files.length === 0 && !err) {
        setTimeout(() => {
          files = realFiles();
          if (files.length === 0) return reject(new Error('Dosya oluşturulamadı'));
          resolve(path.join(DOWNLOADS_DIR, files[0]));
        }, 2000);
        return;
      }
      if (files.length === 0) return reject(new Error(stderr || err.message));
      resolve(path.join(DOWNLOADS_DIR, files[0]));
    });
  });
}

function downloadDirect(videoUrl, id, format) {
  return new Promise((resolve, reject) => {
    if (!security.safeUrlSync(videoUrl)) {
      return reject(new Error('Engellenen medya adresi'));
    }
    const ext = format === 'mp3' ? 'mp3' : 'mp4';
    const outputPath = path.join(DOWNLOADS_DIR, `${id}_video.${ext}`);
    const ffmpeg = 'C:\\Users\\hoca\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1.2-full_build\\bin\\ffmpeg.exe';

    let cmd;
    if (format === 'mp3') {
      cmd = `"${ffmpeg}" -i "${videoUrl}" -vn -c:a libmp3lame -q:a 0 "${outputPath}" -y`;
    } else {
      cmd = `"${ffmpeg}" -i "${videoUrl}" -c copy "${outputPath}" -y`;
    }

    exec(cmd, { timeout: 600000, maxBuffer: 50 * 1024 * 1024 }, (err) => {
      if (err) return reject(new Error('İndirme başarısız: ' + err.message));
      if (!fs.existsSync(outputPath)) return reject(new Error('Dosya oluşturulamadı'));
      resolve(outputPath);
    });
  });
}

function probeVideo(filePath) {
  return new Promise((resolve, reject) => {
    exec(`"${FFPROBE}" -v error -select_streams v:0 -show_entries stream=codec_name,width,height -show_entries format=format_name -of default=noprint_wrappers=1 "${filePath}"`, { timeout: 30000, maxBuffer: 5 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(err);
      const out = {};
      for (const line of stdout.split('\n')) {
        const [k, v] = line.split('=');
        if (k && v !== undefined) out[k.trim()] = v.trim();
      }
      resolve(out);
    });
  });
}

function probeAudio(filePath) {
  return new Promise((resolve, reject) => {
    exec(`"${FFPROBE}" -v error -select_streams a:0 -show_entries stream=codec_name -of default=noprint_wrappers=1 "${filePath}"`, { timeout: 30000, maxBuffer: 5 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(err);
      resolve(stdout.trim().replace('codec_name=', '').trim() || null);
    });
  });
}

function isPhoneUnfriendly(info) {
  const codec = (info.codec_name || '').toLowerCase();
  const height = parseInt(info.height, 10) || 0;
  if (codec === 'h264' && height > 1080) return true;
  if (codec === 'av1') return true;
  return false;
}

async function ensurePhoneCompatible(filePath) {
  try {
    if (!/\.(mp4|webm|mkv|mov|m4v)$/i.test(filePath)) return filePath;
    let info;
    try {
      info = await probeVideo(filePath);
    } catch {
      return filePath;
    }
    if (!isPhoneUnfriendly(info)) return filePath;

    const audio = await probeAudio(filePath).catch(() => null);
    const isMp4 = /\.mp4$/i.test(filePath);
    const tmpPath = filePath + '.hevc.mp4';

    let audioArg;
    if (audio && /^(aac|mp3)$/i.test(audio)) {
      audioArg = '-c:a copy';
    } else {
      audioArg = '-c:a aac -b:a 192k';
    }

    const enc = pickVideoEncoder();
    let cmd = `"${FFMPEG}" -y -i "${filePath}" ${enc.args} -tag:v hvc1 -pix_fmt yuv420p ${audioArg} "${tmpPath}"`;
    try {
      execSync(cmd, { timeout: 1800000, maxBuffer: 50 * 1024 * 1024, stdio: 'pipe' });
    } catch {
      const fallback = 'libx265 -preset veryfast';
      if (enc.name !== 'libx265') {
        cmd = `"${FFMPEG}" -y -i "${filePath}" ${fallback} -tag:v hvc1 -pix_fmt yuv420p ${audioArg} "${tmpPath}"`;
        try {
          execSync(cmd, { timeout: 3600000, maxBuffer: 50 * 1024 * 1024, stdio: 'pipe' });
        } catch {}
      }
    }

    if (!fs.existsSync(tmpPath)) return filePath;

    if (isMp4) {
      fs.unlinkSync(filePath);
      fs.renameSync(tmpPath, filePath);
    } else {
      const newPath = filePath.replace(/\.(mp4|webm|mkv|mov|m4v|part)$/i, '') + '.mp4';
      if (fs.existsSync(newPath)) fs.unlinkSync(newPath);
      fs.unlinkSync(filePath);
      fs.renameSync(tmpPath, newPath);
      return newPath;
    }
    return filePath;
  } catch {
    return filePath;
  }
}

async function finalize(filePath) {
  if (!filePath) return filePath;
  return filePath;
}

module.exports = { getInfo, download, downloadSection, finalize };