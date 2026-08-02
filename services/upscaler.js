const fs = require('fs');
const path = require('path');
const { exec, execSync } = require('child_process');

const DOWNLOADS_DIR = path.join(__dirname, '..', 'downloads');
const TOOLS_DIR = path.join(__dirname, '..', 'tools');
const ESRGAN_DIR = path.join(TOOLS_DIR, 'realesrgan');
const ESRGAN_EXE = path.join(ESRGAN_DIR, 'realesrgan-ncnn-vulkan.exe');
const ESRGAN_MODELS = path.join(ESRGAN_DIR, 'models');

function findFfmpeg() {
  const candidates = [
    'C:\\Users\\hoca\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1.2-full_build\\bin\\ffmpeg.exe',
    'ffmpeg',
  ];
  for (const c of candidates) {
    try {
      execSync(`"${c}" -version`, { timeout: 5000, stdio: 'pipe' });
      return c;
    } catch {}
  }
  return 'ffmpeg';
}

const FFMPEG = findFfmpeg();
const TARGETS = { '720': 1280, '1080': 1920, '1440': 2560, '2160': 3840 };

function runCmd(cmd, timeout) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    console.log('[Upscaler]', cmd);
    exec(cmd, { timeout, maxBuffer: 500 * 1024 * 1024 }, (err, stdout, stderr) => {
      const elapsed = ((Date.now() - start) / 1000).toFixed(1);
      if (err) {
        const lines = (stderr || err.message || '').split('\n');
        const errLines = lines.filter(l => /[Ee]rror|[Ii]nvalid|[Ff]ailed|[Nn]ot found/i.test(l));
        const msg = errLines.length > 0 ? errLines.join('; ').slice(0, 500) : lines.slice(-3).join(' ').slice(0, 500);
        console.error(`[Upscaler] HATA (${elapsed}s):`, msg);
        return reject(new Error(msg));
      }
      console.log(`[Upscaler] OK (${elapsed}s)`);
      resolve();
    });
  });
}

function getVideoInfo(inputPath) {
  return new Promise((resolve) => {
    exec(`"${FFMPEG}" -i "${inputPath}" 2>&1`, { timeout: 30000 }, (err, stdout, stderr) => {
      const out = stderr || stdout || '';
      let w = 640, h = 360, fps = 30;
      for (const line of out.split('\n')) {
        const m = line.match(/(\d{3,4})x(\d{3,4})/);
        if (m) { w = parseInt(m[1]); h = parseInt(m[2]); }
        const fpsMatch = line.match(/(\d+\.?\d*)\s*fps/);
        if (fpsMatch) { fps = parseFloat(fpsMatch[1]); }
      }
      resolve({ w, h, fps });
    });
  });
}

function getDuration(inputPath) {
  try {
    const out = execSync(`"${FFMPEG}" -i "${inputPath}" 2>&1`, { timeout: 15000 }).toString();
    const dm = out.match(/Duration:\s*(\d+):(\d+):(\d+\.\d+)/);
    return dm ? parseInt(dm[1])*3600 + parseInt(dm[2])*60 + parseFloat(dm[3]) : 10;
  } catch {
    return 10;
  }
}

async function upscale(inputPath, id, targetRes, isAnime) {
  if (!fs.existsSync(DOWNLOADS_DIR)) fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });

  const targetPx = TARGETS[targetRes] || 1920;
  const outputPath = path.join(DOWNLOADS_DIR, `${id}_upscaled.mp4`);

  const info = await getVideoInfo(inputPath);
  const maxDim = Math.max(info.w, info.h);
  if (maxDim >= 3840 && targetPx <= maxDim * 1.1) {
    throw new Error('Video zaten yüksek çözünürlüklü (' + info.w + 'x' + info.h + ')');
  }

  if (fs.existsSync(ESRGAN_EXE) && fs.existsSync(ESRGAN_MODELS)) {
    try {
      return await upscaleAi(inputPath, id, outputPath, info, targetPx, maxDim, isAnime);
    } catch (err) {
      console.log('[Upscaler] AI yükseltme hatası, FFmpeg deneniyor:', err.message);
    }
  }

  await upscaleFfmpeg(inputPath, outputPath, targetPx);
  return outputPath;
}

async function upscaleAi(inputPath, id, outputPath, info, targetPx, maxDim, isAnime) {
  const workDir = path.join(__dirname, '..', 'uploads', id);
  fs.mkdirSync(workDir, { recursive: true });
  const frameDir = path.join(workDir, 'frames');
  const esrganDir = path.join(workDir, 'aiout');
  const aacPath = path.join(workDir, 'audio.aac');
  fs.mkdirSync(frameDir, { recursive: true });
  fs.mkdirSync(esrganDir, { recursive: true });

  try {
    console.log('[Upscaler] Ses ayıklanıyor...');
    await runCmd(`"${FFMPEG}" -i "${inputPath}" -vn -acodec copy "${aacPath}" -y`, 60000);

    const durationSec = getDuration(inputPath);
    const srcFps = info.fps || 24;
    const extractFps = Math.min(srcFps, 30);
    const maxFrames = Math.min(Math.ceil(extractFps * durationSec), Math.ceil(extractFps * 10));

    console.log(`[Upscaler] Video: ${info.w}x${info.h}, ${durationSec}s, ${srcFps}fps`);
    console.log(`[Upscaler] Çıkarılacak: ${extractFps}fps, ${maxFrames} kare`);

    const modelName = isAnime ? 'realesr-animevideov3-x4' : 'realesrgan-x4plus';

    const idealPreScalePx = Math.ceil(targetPx / 4);
    const needsPreScale = maxDim < idealPreScalePx;

    if (needsPreScale) {
      const preScaleTarget = Math.min(maxDim * 4, idealPreScalePx);
      console.log(`[Upscaler] Ön ölçeklendirme: ${maxDim}px -> ${preScaleTarget}px (AI 4x için)`);
      await runCmd(
        `"${FFMPEG}" -i "${inputPath}" -vf "fps=${extractFps},scale=-2:${preScaleTarget}:flags=lanczos"` +
        ` -vframes ${maxFrames} "${path.join(frameDir, 'f_%05d.png')}" -y`,
        300000
      );
    } else {
      await runCmd(
        `"${FFMPEG}" -i "${inputPath}" -vf "fps=${extractFps}"` +
        ` -vframes ${maxFrames} "${path.join(frameDir, 'f_%05d.png')}" -y`,
        300000
      );
    }

    console.log('[Upscaler] Real-ESRGAN yapay zeka yükseltme başladı...');
    const scaleFactor = 4;
    const aiTimeout = Math.max(600000, maxFrames * 20000);

    await runCmd(
      `"${ESRGAN_EXE}" -i "${frameDir}" -o "${esrganDir}" -s ${scaleFactor} -m "${ESRGAN_MODELS}"` +
      ` -n ${modelName} -g 1 -t 256 -j 1:2:2`,
      aiTimeout
    );

    const aiWidth = info.w * scaleFactor;
    const finalScale = aiWidth !== targetPx ? `,scale=${targetPx}:-2:flags=lanczos` : '';

    console.log('[Upscaler] Video birleştiriliyor...');
    const combineCmd = [
      `"${FFMPEG}" -framerate ${extractFps} -i "${path.join(esrganDir, 'f_%05d.png')}"`,
      fs.existsSync(aacPath) && fs.statSync(aacPath).size > 100 ? ` -i "${aacPath}" -c:a aac -map 0:v:0 -map 1:a:0` : '',
      `-vf "format=yuv420p${finalScale},unsharp=5:5:0.6:3:3:0.4"`,
      `-c:v libx264 -preset medium -crf 16`,
      `"${outputPath}" -y`,
    ].filter(Boolean).join(' ');
    await runCmd(combineCmd, 300000);

    if (!fs.existsSync(outputPath)) throw new Error('Video oluşturulamadı');

    const size = (fs.statSync(outputPath).size / 1024 / 1024).toFixed(1);
    console.log(`[Upscaler] Tamamlandı: ${size}MB`);
    return outputPath;
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
  }
}

async function upscaleFfmpeg(inputPath, outputPath, targetPx) {
  const cmd = [
    `"${FFMPEG}" -i "${inputPath}"`,
    `-vf "hqdn3d=2:1:2:1,scale=-2:${targetPx}:flags=lanczos,` +
    `unsharp=9:9:1.8:5:5:1.2,eq=saturation=1.3:contrast=1.1:brightness=0.02"`,
    `-c:v libx264 -preset medium -crf 16`,
    `-c:a aac -b:a 192k -movflags +faststart "${outputPath}" -y`,
  ].join(' ');
  await runCmd(cmd, 600000);
  if (!fs.existsSync(outputPath)) throw new Error('Çıktı dosyası oluşturulamadı');
}

module.exports = { upscale };
