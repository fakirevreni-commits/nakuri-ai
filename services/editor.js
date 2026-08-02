const { execSync, exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const { pickVideoEncoder } = require('./encoderPicker');

const DOWNLOADS_DIR = path.join(__dirname, '..', 'downloads');

const UPSCALE_PROFILES = {
  // Hızlı - düşük kalite, çok hızlı
  fast: {
    preset: 'ultrafast',
    crf: 28,
    tune: 'fastdecode',
    scaler: 'lanczos',
  },
  // Dengeli - orta hız, iyi kalite
  balanced: {
    preset: 'faster',
    crf: 23,
    tune: '',
    scaler: 'lanczos',
  },
  // Kalite odaklı - yavaş, en iyi kalite
  quality: {
    preset: 'slow',
    crf: 18,
    tune: '',
    scaler: 'lanczos',
  },
};

const TARGET_RESOLUTIONS = {
  '1080p': { width: 1920, height: 1080 },
  '2k': { width: 2560, height: 1440 },
  '4k': { width: 3840, height: 2160 },
};

function findFfmpeg() {
  const candidates = [
    'ffmpeg',
    'C:\\Users\\hoca\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1.2-full_build\\bin\\ffmpeg.exe',
    'C:\\Users\\hoca\\AppData\\Local\\Microsoft\\WinGet\\Links\\ffmpeg.exe',
  ];
  for (const c of candidates) {
    try {
      execSync(`"${c}" -version`, { timeout: 5000, stdio: 'pipe' });
      return c;
    } catch (e) { /* try next */ }
  }
  const envPath = process.env.PATH || '';
  for (const dir of envPath.split(';')) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    try {
      const full = path.join(trimmed, 'ffmpeg.exe');
      if (fs.existsSync(full)) return full;
      const fullNoExt = path.join(trimmed, 'ffmpeg');
      if (fs.existsSync(fullNoExt)) return fullNoExt;
    } catch (e) { /* ignore */ }
  }
  return 'ffmpeg';
}

const FFMPEG = findFfmpeg();

function formatTime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.round((seconds % 1) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function trimFromUrl(inputUrl, id, startTime, endTime, toAudio) {
  return new Promise((resolve, reject) => {
    const ext = toAudio ? 'mp3' : 'mp4';
    const outputName = `${id}_trimmed.${ext}`;
    const outputPath = path.join(DOWNLOADS_DIR, outputName);

    const duration = endTime - startTime;
    const startFormatted = formatTime(startTime);

    let cmd;
    if (toAudio) {
      cmd = `"${FFMPEG}" -ss ${startFormatted} -t ${duration} -i "${inputUrl}" -vn -c:a libmp3lame -q:a 0 "${outputPath}" -y`;
    } else {
      cmd = `"${FFMPEG}" -ss ${startFormatted} -t ${duration} -i "${inputUrl}" -c copy -avoid_negative_ts make_zero "${outputPath}" -y`;
    }

    exec(cmd, { timeout: 600000, maxBuffer: 50 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error('Video kesme başarısız: ' + tail(stderr || err.message)));
      if (!fs.existsSync(outputPath)) return reject(new Error('Kesilen dosya oluşturulamadı'));
      resolve(outputPath);
    });
  });
}

function trim(inputPath, id, startTime, endTime, toAudio) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(inputPath)) return reject(new Error('Kaynak dosya bulunamadı'));

    const ext = toAudio ? 'mp3' : 'mp4';
    const outputName = `${id}_trimmed.${ext}`;
    const outputPath = path.join(DOWNLOADS_DIR, outputName);

    const duration = endTime - startTime;
    const startFormatted = formatTime(startTime);

    let cmd;
    if (toAudio) {
      cmd = `"${FFMPEG}" -i "${inputPath}" -ss ${startFormatted} -t ${duration} -vn -c:a libmp3lame -q:a 0 "${outputPath}" -y`;
    } else {
      cmd = `"${FFMPEG}" -i "${inputPath}" -ss ${startFormatted} -t ${duration} -c copy -avoid_negative_ts make_zero "${outputPath}" -y`;
    }

    exec(cmd, { timeout: 600000, maxBuffer: 50 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error('Video kesme başarısız: ' + tail(stderr || err.message)));
      if (!fs.existsSync(outputPath)) return reject(new Error('Kesilen dosya oluşturulamadı'));
      resolve(outputPath);
    });
  });
}

function tail(text, n = 400) {
  if (!text) return 'Bilinmeyen hata';
  const lines = String(text).split('\n');
  return lines.slice(-Math.min(n, lines.length)).join('\n').trim() || 'Bilinmeyen hata';
}

module.exports = { trim, trimFromUrl, upscale };

async function upscale(inputPath, id, targetRes, profile = 'balanced', hardwareAccel = false) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(inputPath)) return reject(new Error('Kaynak dosya bulunamadı'));

    const target = TARGET_RESOLUTIONS[targetRes.toLowerCase()];
    if (!target) return reject(new Error('Geçersiz hedef çözünürlük: 1080p, 2k, 4k'));

    const prof = UPSCALE_PROFILES[profile];
    if (!prof) return reject(new Error('Geçersiz profil: fast, balanced, quality'));

    const encoder = pickVideoEncoder(hardwareAccel);
    const ext = 'mp4';
    const outputName = `${id}_upscaled_${targetRes}.${ext}`;
    const outputPath = path.join(DOWNLOADS_DIR, outputName);

    let vf = `scale=${target.width}:${target.height}:flags=${prof.scaler}`;
    
    let cmd;
    if (encoder.type === 'nvenc') {
      cmd = `"${FFMPEG}" -hwaccel cuda -i "${inputPath}" -vf "${vf}" -c:v ${encoder.name} -preset ${prof.preset} -cq ${prof.crf} ${prof.tune ? `-tune ${prof.tune}` : ''} -c:a copy "${outputPath}" -y`;
    } else if (encoder.type === 'qsv') {
      cmd = `"${FFMPEG}" -hwaccel qsv -i "${inputPath}" -vf "${vf}" -c:v ${encoder.name} -preset ${prof.preset} -global_quality ${prof.crf} -c:a copy "${outputPath}" -y`;
    } else {
      cmd = `"${FFMPEG}" -i "${inputPath}" -vf "${vf}" -c:v libx264 -preset ${prof.preset} -crf ${prof.crf} ${prof.tune ? `-tune ${prof.tune}` : ''} -c:a copy "${outputPath}" -y`;
    }

    exec(cmd, { timeout: 1800000, maxBuffer: 100 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error('Yükseltme başarısız: ' + tail(stderr || err.message)));
      if (!fs.existsSync(outputPath)) return reject(new Error('Yükseltilen dosya oluşturulamadı'));
      resolve(outputPath);
    });
  });
}
