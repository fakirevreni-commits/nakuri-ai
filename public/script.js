// ========== UPSCALE ==========

let upscaleFile = null;
let upscaleRes = '1080';
let upscaleMode = 'ffmpeg'; // 'ffmpeg' or 'ai'
let upscaleProfile = 'fast'; // 'fast', 'balanced', 'quality'

document.getElementById('upscaleFileInput').addEventListener('change', (e) => {
  upscaleFile = e.target.files[0];
  if (upscaleFile) {
    document.getElementById('upscaleFileName').textContent = upscaleFile.name;
    document.getElementById('upscalePreview').src = URL.createObjectURL(upscaleFile);
    document.getElementById('upscaleInfo').classList.remove('hidden');
  }
});

document.getElementById('upscaleUrl').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') loadUpscaleUrl();
});
document.getElementById('upscaleUrlBtn').addEventListener('click', loadUpscaleUrl);

function setUpscaleRes(res) {
  upscaleRes = res;
  document.querySelectorAll('[data-res]').forEach(b => {
    b.classList.toggle('active', b.dataset.res === res);
  });
}

function setUpscaleMode(mode) {
  upscaleMode = mode;
  const ffmpegOptions = document.querySelectorAll('.ffmpeg-options');
  ffmpegOptions.forEach(el => el.style.display = mode === 'ffmpeg' ? 'block' : 'none');
  document.querySelectorAll('[name="upscaleMode"]').forEach(r => {
    r.closest('.mode-option').classList.toggle('active', r.value === mode);
  });
}

function setUpscaleProfile(profile) {
  upscaleProfile = profile;
  document.querySelectorAll('[data-profile]').forEach(b => {
    b.classList.toggle('active', b.dataset.profile === profile);
  });
}

async function loadUpscaleUrl() {
  const url = document.getElementById('upscaleUrl').value.trim();
  if (!url) return;
  upscaleFile = null;
  document.getElementById('upscaleFileInput').value = '';
  document.getElementById('upscaleFileName').textContent = 'URL: ' + url.split('/').pop();
  document.getElementById('upscalePreview').src = url;
  document.getElementById('upscaleInfo').classList.remove('hidden');
}

async function startUpscale() {
  const fd = new FormData();
  let nameOrUrl = '';
  if (upscaleFile) {
    fd.append('video', upscaleFile);
    nameOrUrl = upscaleFile.name;
  } else {
    const url = document.getElementById('upscaleUrl').value.trim();
    if (!url) return alert('Video seçin veya URL girin');
    fd.append('url', url);
    nameOrUrl = url;
  }
  fd.append('targetRes', upscaleRes);
  fd.append('isAnime', /anime/i.test(nameOrUrl) ? 'true' : 'false');
  fd.append('useAI', upscaleMode === 'ai' ? 'true' : 'false');
  if (upscaleMode === 'ffmpeg') {
    fd.append('profile', upscaleProfile);
    fd.append('hardwareAccel', document.getElementById('hardwareAccel').checked ? 'true' : 'false');
  }

  const loadingText = upscaleMode === 'ai' 
    ? 'Yapay zeka yükseltme yapılıyor (daha uzun sürebilir)...'
    : 'Hızlı yükseltme yapılıyor...';
  showLoading(loadingText);
  try {
    const res = await fetch('/api/upscale', { method: 'POST', body: fd });
    if (!res.ok) { const e = await res.json(); throw new Error(e.error); }
    const data = await res.json();
    document.getElementById('progressFill').style.width = '100%';
    document.getElementById('loadingText').textContent = 'Yükseltme hazır!';
    const a = document.createElement('a');
    a.href = data.downloadUrl;
    a.download = data.filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(hideLoading, 2000);
  } catch (err) { hideLoading(); alert('Hata: ' + err.message); }
}

// ========== SITE BROWSER ==========

let siteVideos = [];
let sitePageUrl = '';
let selectedDlFormat = 'mp4';
let selectedDlQuality = '720';
let selectedVideoIndex = 0;
let browserActive = false;

document.getElementById('scanSiteBtn').addEventListener('click', () => navigateToSite());
document.getElementById('siteUrl').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') navigateToSite();
});
document.getElementById('siteScreenshot').addEventListener('click', handleScreenshotClick);
document.getElementById('siteScreenshot').addEventListener('wheel', handleScreenshotWheel, { passive: true });

document.getElementById('browserBack').addEventListener('click', async () => {
  document.getElementById('detectLoading').classList.remove('hidden');
  try {
    const res = await fetch('/api/browser/back', { method: 'POST' });
    if (res.ok) updateBrowserView(await res.json());
  } catch {}
  document.getElementById('detectLoading').classList.add('hidden');
});

document.getElementById('browserForward').addEventListener('click', async () => {
  document.getElementById('detectLoading').classList.remove('hidden');
  try {
    const res = await fetch('/api/browser/forward', { method: 'POST' });
    if (res.ok) updateBrowserView(await res.json());
  } catch {}
  document.getElementById('detectLoading').classList.add('hidden');
});

document.getElementById('browserRefresh').addEventListener('click', async () => {
  document.getElementById('detectLoading').classList.remove('hidden');
  try {
    const res = await fetch('/api/browser/refresh', { method: 'POST' });
    if (res.ok) updateBrowserView(await res.json());
  } catch {}
  document.getElementById('detectLoading').classList.add('hidden');
});

document.getElementById('browserFullscreen').addEventListener('click', toggleBrowserFullscreen);

let browserFullscreen = false;
function toggleBrowserFullscreen() {
  browserFullscreen = !browserFullscreen;
  document.querySelector('.browser-content').classList.toggle('fullscreen', browserFullscreen);
  document.getElementById('browserFullscreen').classList.toggle('active', browserFullscreen);
}

// ========== HELPER FUNCTIONS ==========

function showLoading(text) {
  document.getElementById('loadingText').textContent = text;
  document.getElementById('progressFill').style.width = '0%';
  document.getElementById('loadingOverlay').classList.remove('hidden');
}

function hideLoading() {
  document.getElementById('loadingOverlay').classList.add('hidden');
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function formatTime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return (h > 0 ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}

function toggleAuthModal(open, tab = 'login') {
  const modal = document.getElementById('authModal');
  if (open) {
    modal.classList.remove('hidden');
    switchAuthTab(tab);
  } else {
    modal.classList.add('hidden');
  }
}

function closeAuthModal() {
  document.getElementById('authModal').classList.add('hidden');
}

function switchAuthTab(tab) {
  document.getElementById('authTabLogin').classList.toggle('active', tab === 'login');
  document.getElementById('authTabRegister').classList.toggle('active', tab === 'register');
  document.getElementById('loginForm').classList.toggle('hidden', tab !== 'login');
  document.getElementById('registerForm').classList.toggle('hidden', tab !== 'register');
  document.getElementById('loginError').textContent = '';
  document.getElementById('registerError').textContent = '';
}

async function handleLogin(e) {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  const email = document.getElementById('loginEmail').value;
  const password = document.getElementById('loginPassword').value;
  btn.disabled = true; btn.textContent = 'Giriş yapılıyor...';
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
      credentials: 'include'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    window.location.reload();
  } catch (err) {
    document.getElementById('loginError').textContent = err.message;
  } finally {
    btn.disabled = false; btn.textContent = 'Giriş Yap';
  }
}

async function handleRegister(e) {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  const username = document.getElementById('regUsername').value;
  const email = document.getElementById('regEmail').value;
  const password = document.getElementById('regPassword').value;
  btn.disabled = true; btn.textContent = 'Kayıt yapılıyor...';
  try {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, email, password }),
      credentials: 'include'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    window.location.reload();
  } catch (err) {
    document.getElementById('registerError').textContent = err.message;
  } finally {
    btn.disabled = false; btn.textContent = 'Kayıt Ol';
  }
}

function handleLogout() {
  fetch('/api/auth/logout', { method: 'POST', credentials: 'include' })
    .then(() => window.location.reload());
}

function openAuthModal(tab) {
  toggleAuthModal(true, tab);
}

function openPremiumModal() {
  document.getElementById('premiumModal').classList.remove('hidden');
}

function closePremiumModal() {
  document.getElementById('premiumModal').classList.add('hidden');
}

function openDownloadOptions() {
  document.getElementById('dlOptionsModal').classList.remove('hidden');
}

function closeDownloadOptions() {
  document.getElementById('dlOptionsModal').classList.add('hidden');
}

function toggleUserDropdown() {
  document.getElementById('userDropdown').classList.toggle('hidden');
}

document.addEventListener('click', (e) => {
  if (!e.target.closest('.user-menu')) {
    document.getElementById('userDropdown').classList.add('hidden');
  }
});