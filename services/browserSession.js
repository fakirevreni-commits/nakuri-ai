const { chromium } = require('playwright');
const security = require('./security');

let browser = null;
let context = null;
let page = null;
let currentUrl = '';

function privateRouteGuard(route) {
  try {
    const host = new URL(route.request().url()).hostname;
    if (security.isPrivateHostname(host)) {
      route.abort();
      return true;
    }
  } catch {}
  return false;
}

async function getPage() {
  if (page && page.isClosed()) page = null;
  if (page) return page;
  if (!browser || !browser.isConnected()) {
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-blink-features=AutomationControlled']
    });
  }
  if (!context) {
    context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 720 },
      locale: 'tr-TR',
    });
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => false });
    });
  }
  page = await context.newPage();

  await page.route('**/*', (route) => {
    if (privateRouteGuard(route)) return;
    const url = route.request().url();
    if (/\.(mp4|m3u8|webm|ogg|ts)(\?|$)/i.test(url)) {
      route.abort();
    } else {
      route.continue();
    }
  });

  return page;
}

async function snapshot() {
  const p = await getPage();
  const ss = await p.screenshot({ type: 'jpeg', quality: 60, fullPage: false });
  return ss.toString('base64');
}

async function detectVideos() {
  const p = await getPage();
  return await p.evaluate(() => {
    const urls = [];
    const seen = new Set();
    function add(u) { if (u && u.startsWith('http') && !seen.has(u)) { seen.add(u); urls.push(u); } }
    document.querySelectorAll('video').forEach(v => { add(v.src); v.querySelectorAll('source').forEach(s => add(s.src)); });
    document.querySelectorAll('[src*=".mp4"],[src*=".m3u8"],[src*=".webm"]').forEach(el => add(el.src));
    document.querySelectorAll('meta[property="og:video"],meta[property="og:video:url"],meta[name="twitter:player"]').forEach(m => add(m.content));
    document.querySelectorAll('link[rel="video_src"],link[rel="alternate"][type*="video"]').forEach(l => add(l.href));
    document.querySelectorAll('script[type="application/ld+json"]').forEach(s => {
      try { JSON.stringify(JSON.parse(s.textContent)).replace(/https?:\/\/[^"\'\\\s]+\.(mp4|m3u8|webm)(\?[^"\'\\\s]*)?/gi, m => add(m)); } catch {}
    });
    document.querySelectorAll('script').forEach(s => {
      (s.textContent || '').replace(/https?:\/\/[^"\'\\\s<>]+\.(mp4|m3u8|webm|ts)[^"\'\\\s<>]*/gi, m => add(m));
    });
    return urls;
  });
}

async function navigate(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    throw new Error('Geçersiz URL: ' + String(url).slice(0, 80) + (String(url).length > 80 ? '...' : ''));
  }
  if (!security.safeUrlSync(url)) {
    throw new Error('Bu adrese erişime izin verilmiyor (özel ağ adresi).');
  }
  const p = await getPage();
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await p.waitForTimeout(2000);
  currentUrl = p.url();
  const screenshot = await snapshot();
  const urls = await detectVideos();
  const title = await p.title().catch(() => 'Sayfa');
  return { url: currentUrl, title, screenshot, urls };
}

async function click(x, y) {
  const p = await getPage();
  try {
    await p.mouse.click(x, y);
    await p.waitForTimeout(1500);
    currentUrl = p.url();
  } catch {}
  const screenshot = await snapshot();
  const urls = await detectVideos();
  return { url: currentUrl, screenshot, urls };
}

async function scroll(dx, dy) {
  const p = await getPage();
  try {
    await p.evaluate((sx, sy) => { window.scrollBy(sx, sy); }, dx, dy);
    await p.waitForTimeout(500);
  } catch {}
  const screenshot = await snapshot();
  return { url: currentUrl, screenshot };
}

async function back() {
  const p = await getPage();
  try {
    await p.goBack({ timeout: 15000 });
    await p.waitForTimeout(1000);
    currentUrl = p.url();
  } catch {}
  const screenshot = await snapshot();
  const urls = await detectVideos();
  return { url: currentUrl, screenshot, urls };
}

async function forward() {
  const p = await getPage();
  try {
    await p.goForward({ timeout: 15000 });
    await p.waitForTimeout(1000);
    currentUrl = p.url();
  } catch {}
  const screenshot = await snapshot();
  const urls = await detectVideos();
  return { url: currentUrl, screenshot, urls };
}

async function refresh() {
  const p = await getPage();
  try {
    await p.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await p.waitForTimeout(1000);
    currentUrl = p.url();
  } catch {}
  const screenshot = await snapshot();
  const urls = await detectVideos();
  return { url: currentUrl, screenshot, urls };
}

async function cleanup() {
  if (page) { try { await page.close(); } catch {} page = null; }
  if (context) { try { await context.close(); } catch {} context = null; }
  if (browser) { try { await browser.close(); } catch {} browser = null; }
}

module.exports = { navigate, click, scroll, back, forward, refresh, cleanup };
