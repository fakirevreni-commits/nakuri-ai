const express = require('express');
const helmet = require('helmet');
const path = require('path');
const fs = require('fs');
const cookieParser = require('cookie-parser');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const downloader = require('./services/downloader');
const editor = require('./services/editor');
const scraper = require('./services/scraper');
const auth = require('./services/auth');
const upscaler = require('./services/upscaler');
const browserSession = require('./services/browserSession');
const config = require('./services/config');
const db = require('./services/db');
const billing = require('./services/billing');
const security = require('./services/security');
const { rateLimit } = require('./services/ratelimit');

const upload = multer({
  dest: path.join(__dirname, 'uploads'),
  limits: { fileSize: config.uploadMaxSize },
  fileFilter: (_req, file, cb) => {
    if (file && /^video\//i.test(file.mimetype)) return cb(null, true);
    cb(new Error('Sadece video dosyaları yüklenebilir'));
  },
});

const FFMPEG_DIR = 'C:\\Users\\hoca\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1.2-full_build\\bin';
process.env.PATH = FFMPEG_DIR + ';' + (process.env.PATH || '');

const app = express();
const PORT = config.port;

if (config.trustProxy) app.set('trust proxy', config.trustProxy);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://cdnjs.cloudflare.com'],
      styleSrcElem: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://cdnjs.cloudflare.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'https://cdnjs.cloudflare.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:', 'http:'],
      mediaSrc: ["'self'", 'blob:', 'https:', 'http:'],
      connectSrc: ["'self'", 'https:'],
      frameAncestors: ["'none'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
    },
  },
  crossOriginEmbedderPolicy: false,
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

app.use((req, _res, next) => {
  req.clientIp = (req.ip || req.connection?.remoteAddress || '').replace(/^::ffff:/, '');
  next();
});

const https = require('https');
const http = require('http');

function getFileSize(url) {
  return new Promise((resolve) => {
    if (!security.safeUrlSync(url)) return resolve(0);
    const mod = url.startsWith('https') ? https : http;
    const req = mod.request(url, { method: 'HEAD', timeout: 5000 }, (res) => {
      const ct = res.headers['content-type'] || '';
      const size = /video|audio|octet-stream/i.test(ct) ? parseInt(res.headers['content-length'] || '0', 10) : 0;
      resolve(size || 0);
      res.resume();
    });
    req.on('error', () => resolve(0));
    req.end();
  });
}

function formatSize(bytes) {
  if (!bytes || bytes === 0) return '? MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return (bytes / 1024).toFixed(0) + ' KB';
  return mb.toFixed(1) + ' MB';
}

async function mapVideos(videoUrls) {
  const results = [];
  for (const v of videoUrls) {
    const isStream = /m3u8/i.test(v);
    let size = 0;
    let sizeText = isStream ? 'Canli/Stream' : '? MB';
    if (!isStream) {
      size = await getFileSize(v);
      sizeText = formatSize(size);
    }
    results.push({
      index: results.length,
      url: v,
      type: isStream ? 'm3u8' : /\.mp4/i.test(v) ? 'mp4' : 'other',
      size,
      sizeText,
    });
  }
  results.sort((a, b) => b.size - a.size);
  results.forEach((r, i) => r.index = i);
  return results;
}

const pendingFiles = new Map();

function registerPending(userId, outputPath) {
  const id = uuidv4();
  const filename = path.basename(outputPath);
  pendingFiles.set(id, { path: outputPath, filename, userId, createdAt: Date.now() });
  setTimeout(() => {
    const f = pendingFiles.get(id);
    if (f) { try { fs.unlinkSync(f.path); } catch {} pendingFiles.delete(id); }
  }, 15 * 60 * 1000);
  return { id, filename };
}

function requireAdmin(req, res, next) {
  if (!req.user || !['admin', 'owner'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Admin yetkisi gerekli' });
  }
  next();
}

function requireOwner(req, res, next) {
  if (!req.user || req.user.role !== 'owner') {
    return res.status(403).json({ error: 'Bu işlem için sahip (owner) yetkisi gerekli' });
  }
  next();
}

function maxQualityFor(user) {
  return db.isPremium(user) ? config.premiumQuota.maxQuality : config.freeQuota.maxQuality;
}

function clampQuality(user, quality) {
  const allowed = parseInt(maxQualityFor(user), 10) || 720;
  const q = parseInt(quality, 10) || 0;
  return q > 0 && q <= allowed ? String(q) : String(allowed);
}

function authorizeDownload(req, res) {
  if (!req.user) {
    res.status(401).json({ error: 'İndirmek için giriş yapmalısın' });
    return null;
  }
  if (!req.user.emailVerified) {
    res.status(403).json({ error: 'E-postanı doğrulamadan indiremezsin. Mailini kontrol et.' });
    return null;
  }
  const limit = db.isPremium(req.user) ? config.premiumQuota.downloadsPerDay : config.freeQuota.downloadsPerDay;
  const used = db.getUsageToday(req.user.id);
  if (used >= limit) {
    res.status(403).json({ error: `Günlük indirme limitin doldu (${used}/${limit}). Premium'a geçmek için hesabını yükselt.` });
    return null;
  }
  return req.user;
}

function validateTrimTimes(startTime, endTime) {
  const s = parseFloat(startTime);
  const e = parseFloat(endTime);
  if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e <= s) {
    throw new Error('Geçerli başlangıç ve bitiş süreleri girin');
  }
  return { s, e };
}

// ========== BILGI / INDIRME ==========

app.post('/api/info', rateLimit({ windowMs: 60 * 1000, max: 20, keyPrefix: 'info' }), async (req, res) => {
  try {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'URL gerekli' });
    await security.assertSafeUrl(url);
    const info = await downloader.getInfo(url);
    res.json(info);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/download', auth.authOptional, rateLimit({ windowMs: 60 * 1000, max: 10, keyPrefix: 'dl' }), async (req, res) => {
  try {
    const { url, format, quality, startTime, endTime } = req.body;
    if (!url) return res.status(400).json({ error: 'URL gerekli' });
    await security.assertSafeUrl(url);
    const user = authorizeDownload(req, res);
    if (!user) return;

    const effectiveQuality = clampQuality(user, quality);
    const id = uuidv4();
    const isAudio = format === 'mp3';
    const hasTrim = startTime && endTime;
    let outputPath;
    if (hasTrim) {
      const { s, e } = validateTrimTimes(startTime, endTime);
      try {
        outputPath = await downloader.downloadSection(url, id, effectiveQuality, s, e, isAudio);
      } catch (err) {
        const fullPath = await downloader.download(url, id, 'mp4', effectiveQuality);
        outputPath = await editor.trim(fullPath, id, s, e, isAudio);
        try { fs.unlinkSync(fullPath); } catch {}
        outputPath = await downloader.finalize(outputPath);
      }
    } else {
      outputPath = await downloader.download(url, id, isAudio ? 'mp3' : 'mp4', effectiveQuality);
    }
    db.recordDownload(user.id);
    db.logAudit({ userId: user.id, action: 'download', detail: `İndirme: ${String(url).slice(0, 200)} (${effectiveQuality}p)` });
    const { id: fileId, filename } = registerPending(user.id, outputPath);
    res.json({ id: fileId, filename, downloadUrl: `/api/download/${fileId}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/download/:id', (req, res) => {
  const file = pendingFiles.get(req.params.id);
  if (!file) return res.status(404).json({ error: 'Dosya bulunamadı veya süresi doldu' });
  res.download(file.path, file.filename, (err) => {
    if (!err) {
      setTimeout(() => {
        try { fs.unlinkSync(file.path); } catch {}
        pendingFiles.delete(req.params.id);
      }, 60000);
    }
  });
});

app.post('/api/trim-local', auth.authMiddleware, rateLimit({ windowMs: 60 * 1000, max: 5, keyPrefix: 'trim' }), upload.single('video'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Video dosyasi gerekli' });
    const { format } = req.body;
    const { s, e } = validateTrimTimes(req.body.startTime, req.body.endTime);
    const id = uuidv4();
    const isAudio = format === 'mp3';
    const outputPath = await editor.trim(req.file.path, id, s, e, isAudio);
    try { fs.unlinkSync(req.file.path); } catch {}
    const finalized = await downloader.finalize(outputPath);
    const { id: fileId, filename } = registerPending(req.user.id, finalized);
    db.logAudit({ userId: req.user.id, action: 'trim_local', detail: 'Yerel video kesildi' });
    res.json({ id: fileId, filename, downloadUrl: `/api/download/${fileId}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/upscale', auth.authMiddleware, rateLimit({ windowMs: 60 * 1000, max: 3, keyPrefix: 'upscale' }), upload.single('video'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Video dosyasi gerekli' });
    const { targetRes, isAnime, useAI, profile, hardwareAccel } = req.body;
    
    // Frontend 720/1080/2160 gönderiyor, backend 1080p/2k/4k bekliyor - map et
    const resMapInput = { '720': '1080p', '1080': '1080p', '1440': '2k', '2160': '4k' };
    const resMapUpscaler = { '1080p': '1080', '2k': '1440', '4k': '2160' };
    const normalizedRes = resMapInput[targetRes] || targetRes;
    
    if (!normalizedRes || !['1080p', '2k', '4k'].includes(normalizedRes)) {
      return res.status(400).json({ error: 'Geçersiz hedef çözünürlük: 1080p, 2k, 4k' });
    }
    const id = uuidv4();
    
    // useAI=false -> Hızlı FFmpeg upscale (editor.upscale)
    // useAI=true -> Real-ESRGAN AI upscale (upscaler.upscale) - en iyi kalite
    const enableAI = useAI === 'true';
    let outputPath;
    if (enableAI) {
      outputPath = await upscaler.upscale(req.file.path, id, resMapUpscaler[normalizedRes], isAnime === 'true');
    } else {
      const prof = profile || 'balanced';
      outputPath = await editor.upscale(req.file.path, id, normalizedRes, prof, hardwareAccel === 'true');
    }
    
    try { fs.unlinkSync(req.file.path); } catch {}
    const finalized = await downloader.finalize(outputPath);
    const { id: fileId, filename } = registerPending(req.user.id, finalized);
    db.logAudit({ userId: req.user.id, action: 'upscale', detail: `Video ${normalizedRes} ${enableAI ? 'AI' : 'FFmpeg'} ile yükseltildi` });
    res.json({ id: fileId, filename, downloadUrl: `/api/download/${fileId}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ========== AUTH ==========

app.post('/api/auth/register', rateLimit({ windowMs: 15 * 60 * 1000, max: 10, keyPrefix: 'reg' }), async (req, res) => {
  try {
    const { username, email, password } = req.body;
    const isFirst = db.listUsers(1, 0).length === 0;
    const result = await auth.registerUser(username, email, password, isFirst ? 'owner' : 'free');
    res.cookie('nakuri_token', result.token, auth.authCookieOptions());
    db.logAudit({ userId: result.user?.id, action: 'register_login', detail: 'Kayıt sonrası oturum açıldı', ip: req.clientIp });
    res.json({ user: result.user });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 20, keyPrefix: 'login' }), async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'E-posta ve şifre gerekli' });
    const result = await auth.loginUser(email, password, req.clientIp);
    res.cookie('nakuri_token', result.token, auth.authCookieOptions());
    res.json({ user: result.user });
  } catch (err) {
    res.status(401).json({ error: err.message });
  }
});

app.post('/api/auth/verify', async (req, res) => {
  try {
    const { token } = req.body;
    if (!token) return res.status(400).json({ error: 'Token gerekli' });
    res.json(auth.verifyEmail(token));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/_dev/verify-user', (req, res) => {
  if (config.env === 'production') return res.status(404).json({ error: 'not found' });
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: 'email gerekli' });
  const u = db.findUserByEmail(email);
  if (!u) return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
  db.setEmailVerified(u.id, 1);
  res.json({ success: true, email: u.email, verified: true });
});

app.post('/api/auth/forgot', rateLimit({ windowMs: 60 * 60 * 1000, max: 5, keyPrefix: 'forgot' }), async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'E-posta gerekli' });
    res.json(await auth.requestPasswordReset(email));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/reset', async (req, res) => {
  try {
    const { token, password } = req.body;
    if (!token || !password) return res.status(400).json({ error: 'Token ve yeni şifre gerekli' });
    res.json(await auth.resetPassword(token, password));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/auth/me', auth.authMiddleware, (req, res) => {
  res.json(auth.publicUser(req.user));
});

app.post('/api/auth/logout', auth.authMiddleware, (req, res) => {
  db.incrementSecurityVersion(req.user.id);
  db.logAudit({ userId: req.user.id, action: 'logout', detail: 'Tüm oturumlar sonlandırıldı', ip: req.clientIp });
  res.clearCookie('nakuri_token', { path: '/' });
  res.json({ success: true });
});

// ========== ACCOUNT & BILLING ==========

app.get('/api/account', auth.authMiddleware, (req, res) => {
  res.json({
    ...auth.publicUser(req.user),
    usageToday: db.getUsageToday(req.user.id),
  });
});

app.get('/api/plans', (_req, res) => {
  res.json({ plans: billing.getPlans(), provider: config.paymentProvider });
});

app.post('/api/billing/checkout', auth.authMiddleware, async (req, res) => {
  try {
    const { planId } = req.body;
    if (!planId) return res.status(400).json({ error: 'Plan gerekli' });
    const result = await billing.createCheckout({ user: req.user, planId });
    db.logAudit({ userId: req.user.id, action: 'checkout', detail: `Ödeme başlatıldı: ${planId}` });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/billing/webhook', express.raw({ type: () => true }), async (req, res) => {
  try {
    let payload;
    try { payload = JSON.parse(req.body.toString('utf8')); } catch { payload = req.body; }
    await billing.handleWebhook(payload, req.headers['x-signature']);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ========== ADMIN ==========

app.get('/api/admin/users', auth.authMiddleware, requireAdmin, (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
  const offset = parseInt(req.query.offset, 10) || 0;
  const users = db.listUsers(limit, offset).map(u => ({
    ...u,
    usageToday: db.getUsageToday(u.id),
    premium: db.isPremium(u),
  }));
  res.json({ users });
});

app.post('/api/admin/users/:id/role', auth.authMiddleware, requireOwner, (req, res) => {
  const { role } = req.body;
  if (!['free', 'premium', 'admin'].includes(role)) return res.status(400).json({ error: 'Geçersiz rol' });
  const user = db.findUserById(req.params.id);
  if (!user) return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
  if (user.role === 'owner') return res.status(403).json({ error: 'Sahip (owner) rolü değiştirilemez' });
  if (user.id === req.user.id) return res.status(400).json({ error: 'Kendi rolünü değiştiremezsin' });
  db.setUserRole(user.id, role);
  db.logAudit({ userId: req.user.id, action: 'set_role', detail: `${user.email} -> ${role}` });
  res.json({ success: true, user: auth.publicUser(db.findUserById(user.id)) });
});

app.delete('/api/admin/users/:id', auth.authMiddleware, requireAdmin, (req, res) => {
  const user = db.findUserById(req.params.id);
  if (!user) return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
  if (user.id === req.user.id) return res.status(400).json({ error: 'Kendini silemezsin' });
  if ((user.role === 'admin' || user.role === 'owner') && req.user.role !== 'owner') {
    return res.status(403).json({ error: 'Admin/owner silmek için sahip (owner) yetkisi gerekli' });
  }
  db.deleteUser(user.id);
  db.logAudit({ userId: req.user.id, action: 'delete_user', detail: `Silindi: ${user.email}` });
  res.json({ success: true });
});

app.get('/api/admin/audit', auth.authMiddleware, requireAdmin, (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
  res.json({ logs: db.listAudit(limit) });
});

// ========== SITE URL ==========

app.post('/api/site/info', rateLimit({ windowMs: 60 * 1000, max: 15, keyPrefix: 'siteinfo' }), async (req, res) => {
  try {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'URL gerekli' });
    await security.assertSafeUrl(url);

    let result, videoUrls;
    try {
      const ytInfo = await downloader.getInfo(url);
      if (ytInfo && ytInfo.formats && ytInfo.formats.length > 0) {
        videoUrls = [url];
        result = { title: ytInfo.title };
      }
    } catch {}

    if (!videoUrls || videoUrls.length === 0) {
      try {
        result = await scraper.scrapeSite(url);
        videoUrls = result.urls || [];
      } catch {}
    }

    if (!videoUrls || videoUrls.length === 0) {
      try {
        const ytInfo = await downloader.getInfo(url);
        if (ytInfo.directUrl) videoUrls = [ytInfo.directUrl];
      } catch {}
    }

    const videos = await mapVideos(videoUrls || []);
    res.json({
      title: result?.title || 'Sayfa',
      pageUrl: url,
      screenshot: result?.screenshot || null,
      videos,
    });
  } catch (err) {
    res.status(500).json({ error: 'Video taranamadi: ' + err.message });
  }
});

app.post('/api/site/download', auth.authOptional, rateLimit({ windowMs: 60 * 1000, max: 10, keyPrefix: 'sitedl' }), async (req, res) => {
  try {
    const { videoUrl, format, quality } = req.body;
    if (!videoUrl) return res.status(400).json({ error: 'Video URL gerekli' });
    await security.assertSafeUrl(videoUrl);
    const user = authorizeDownload(req, res);
    if (!user) return;
    const id = uuidv4();
    const outputPath = await downloader.download(videoUrl, id, format || 'mp4', clampQuality(user, quality || '720'));
    db.recordDownload(user.id);
    db.logAudit({ userId: user.id, action: 'download', detail: `İndirme: ${String(videoUrl).slice(0, 200)}` });
    const { id: fileId, filename } = registerPending(user.id, outputPath);
    res.json({ id: fileId, filename, downloadUrl: `/api/download/${fileId}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ========== INTERAKTIF TARAYICI ==========

const browserLimit = rateLimit({ windowMs: 60 * 1000, max: 30, keyPrefix: 'browser' });

app.post('/api/browser/navigate', auth.authMiddleware, browserLimit, async (req, res) => {
  try {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'URL gerekli' });
    await security.assertSafeUrl(url);
    const result = await browserSession.navigate(url);
    let videos = await mapVideos(result.urls || []);
    if (videos.length === 0) {
      try {
        const ytInfo = await downloader.getInfo(url);
        if (ytInfo && ytInfo.formats && ytInfo.formats.length > 0) {
          result.urls = [url];
          videos = await mapVideos([url]);
        }
      } catch {}
    }
    res.json({ url: result.url, title: result.title, screenshot: result.screenshot, videos });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/browser/click', auth.authMiddleware, browserLimit, async (req, res) => {
  try {
    const { x, y } = req.body;
    if (!Number.isFinite(parseFloat(x)) || !Number.isFinite(parseFloat(y))) {
      return res.status(400).json({ error: 'Geçerli koordinat girin' });
    }
    const result = await browserSession.click(parseFloat(x), parseFloat(y));
    const videos = await mapVideos(result.urls || []);
    res.json({ url: result.url, screenshot: result.screenshot, videos });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/browser/scroll', auth.authMiddleware, browserLimit, async (req, res) => {
  try {
    const { dx, dy } = req.body;
    const result = await browserSession.scroll(parseFloat(dx) || 0, parseFloat(dy) || 200);
    res.json({ url: result.url, screenshot: result.screenshot });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/browser/back', auth.authMiddleware, browserLimit, async (req, res) => {
  try {
    const result = await browserSession.back();
    const videos = await mapVideos(result.urls || []);
    res.json({ url: result.url, screenshot: result.screenshot, videos });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/browser/forward', auth.authMiddleware, browserLimit, async (req, res) => {
  try {
    const result = await browserSession.forward();
    const videos = await mapVideos(result.urls || []);
    res.json({ url: result.url, screenshot: result.screenshot, videos });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/browser/refresh', auth.authMiddleware, browserLimit, async (req, res) => {
  try {
    const result = await browserSession.refresh();
    const videos = await mapVideos(result.urls || []);
    res.json({ url: result.url, screenshot: result.screenshot, videos });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ========== BOOKMARKLET ==========

const bookmarkletSessions = new Map();

app.post('/api/bookmarklet/import', auth.authMiddleware, (req, res) => {
  const { urls, pageUrl, title } = req.body;
  if (!Array.isArray(urls) || urls.length === 0) return res.status(400).json({ error: 'Video bulunamadi' });
  for (const u of urls) {
    if (!security.safeUrlSync(u)) return res.status(400).json({ error: 'Geçersiz video URL' });
  }
  if (pageUrl && !security.safeUrlSync(pageUrl)) return res.status(400).json({ error: 'Geçersiz sayfa URL' });
  const sessionId = uuidv4().slice(0, 8);
  bookmarkletSessions.set(sessionId, { urls, pageUrl, title: title || 'Bookmarklet', userId: req.user.id, createdAt: Date.now() });
  setTimeout(() => bookmarkletSessions.delete(sessionId), 60 * 60 * 1000);
  res.json({ sessionId, count: urls.length });
});

app.get('/api/bookmarklet/session/:id', auth.authMiddleware, async (req, res) => {
  const session = bookmarkletSessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session bulunamadi' });
  if (session.userId !== req.user.id) return res.status(403).json({ error: 'Bu oturuma erişim yetkin yok' });
  let videoUrls = session.urls || [];
  if (videoUrls.length === 0 && session.pageUrl) {
    try {
      const ytInfo = await downloader.getInfo(session.pageUrl);
      if (ytInfo.directUrl) videoUrls = [ytInfo.directUrl];
    } catch {}
  }
  const videos = await mapVideos(videoUrls);
  res.json({ title: session.title, pageUrl: session.pageUrl, videos });
});

// ========== UPSCALE ==========

app.post('/api/upscale', auth.authMiddleware, rateLimit({ windowMs: 60 * 1000, max: 5, keyPrefix: 'up' }), upload.single('video'), async (req, res) => {
  try {
    const targetRes = req.body.targetRes || '1080';
    const isAnime = req.body.isAnime === 'true' || req.body.isAnime === true;
    const url = req.body.url;
    let inputPath;
    const id = uuidv4();

    if (req.file) {
      inputPath = req.file.path + '.mp4';
      fs.renameSync(req.file.path, inputPath);
    } else if (url) {
      await security.assertSafeUrl(url);
      inputPath = path.join(__dirname, 'uploads', id + '_input.mp4');
      try {
        await downloader.download(url, id, 'mp4', '360');
        const dlDir = path.join(__dirname, 'downloads');
        const files = fs.readdirSync(dlDir).filter(f => f.startsWith(id) && !f.includes('_upscaled'));
        if (files.length === 0) throw new Error('Video indirilemedi');
        const downloadedPath = path.join(dlDir, files[0]);
        fs.copyFileSync(downloadedPath, inputPath);
        try { fs.unlinkSync(downloadedPath); } catch {}
      } catch (err) {
        return res.status(400).json({ error: 'Video indirilemedi: ' + err.message });
      }
    } else {
      return res.status(400).json({ error: 'Video dosyası veya URL gerekli' });
    }

    const outputPath = await upscaler.upscale(inputPath, id, targetRes, isAnime);
    try { fs.unlinkSync(inputPath); } catch {}

    const { id: fileId, filename } = registerPending(req.user.id, outputPath);
    db.logAudit({ userId: req.user.id, action: 'upscale', detail: `Upscale: ${targetRes}p` });
    res.json({ id: fileId, filename, downloadUrl: `/api/download/${fileId}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ========== STATIC ==========

function simplePage(title, bodyHtml) {
  return `<!DOCTYPE html><html lang="tr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${title}</title>
  <style>body{font-family:system-ui,sans-serif;background:#0b0e1a;color:#e8ecf8;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
  .card{background:#141a2e;border:1px solid #232c4d;border-radius:14px;padding:32px;max-width:420px;width:90%;text-align:center}
  h1{font-size:20px;margin:0 0 12px}.ok{color:#4ade80}.err{color:#f87171}a{color:#60a5fa;text-decoration:none}
  input{width:100%;padding:10px;margin:10px 0;border-radius:8px;border:1px solid #2b3660;background:#0b0e1a;color:#fff}
  button{width:100%;padding:11px;border:0;border-radius:8px;background:#6366f1;color:#fff;cursor:pointer;font-weight:600}</style></head>
  <body><div class="card">${bodyHtml}</div></body></html>`;
}

app.get('/verify-email', (_req, res) => {
  res.send(simplePage('E-posta Doğrulama', `
    <h1>E-postanı Doğrula</h1>
    <p class="ok" id="status">Doğrulanıyor...</p>
    <script>
      const token = new URLSearchParams(location.search).get('token');
      fetch('/api/auth/verify', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({token}) })
        .then(r => r.json()).then(d => {
          const el = document.getElementById('status');
          if (d.error) { el.className='err'; el.textContent=d.error; }
          else { el.textContent='E-postan doğrulandı!'; document.body.innerHTML = document.body.innerHTML + '<p><a href="/">Anasayfaya dön</a></p>'; }
        }).catch(() => { const el=document.getElementById('status'); el.className='err'; el.textContent='Bağlantı hatası'; });
    </script>`));
});

app.get('/reset-password', (_req, res) => {
  res.send(simplePage('Şifre Sıfırlama', `
    <h1>Yeni Şifre</h1>
    <input type="password" id="pw" placeholder="En az 8 karakter">
    <button onclick="submitReset()">Şifreyi Güncelle</button>
    <p id="status"></p>
    <script>
      const token = new URLSearchParams(location.search).get('token');
      async function submitReset() {
        const el = document.getElementById('status');
        const r = await fetch('/api/auth/reset', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({token, password: document.getElementById('pw').value}) });
        const d = await r.json();
        if (d.error) { el.className='err'; el.textContent=d.error; }
        else { el.className='ok'; el.textContent='Şifren güncellendi!'; setTimeout(()=>location.href='/', 1500); }
      }
    </script>`));
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'Dosya çok büyük' });
    return res.status(400).json({ error: 'Dosya yükleme hatası: ' + err.message });
  }
  if (err && err.message) return res.status(400).json({ error: err.message });
  res.status(500).json({ error: 'Sunucu hatası' });
});

// ========== OWNER BOOTSTRAP ==========

function bootstrapOwner() {
  try {
    if (config.ownerEmail) {
      const u = db.findUserByEmail(config.ownerEmail);
      if (u) {
        if (u.role !== 'owner') {
          db.setUserRole(u.id, 'owner');
          console.log(`[auth] ${u.email} owner rolüne atandı`);
        }
        return;
      }
    }
    const oldest = db.db.prepare('SELECT id, email FROM users ORDER BY created_at ASC LIMIT 1').get();
    if (oldest) {
      const u = db.findUserById(oldest.id);
      if (u && u.role !== 'owner') {
        db.setUserRole(u.id, 'owner');
        console.log(`[auth] En eski kullanıcı (${u.email}) owner rolüne atandı`);
      }
    }
  } catch (err) {
    console.error('[auth] Owner ataması yapılamadı:', err.message);
  }
}

bootstrapOwner();

app.listen(PORT, () => {
  console.log(`🌐 NAKURİDOWNLOADER calisiyor: http://localhost:${PORT}`);
});

process.on('SIGINT', async () => { await scraper.cleanup(); await browserSession.cleanup(); process.exit(); });
process.on('SIGTERM', async () => { await scraper.cleanup(); await browserSession.cleanup(); process.exit(); });
