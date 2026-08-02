const { chromium } = require('playwright');
const { URL } = require('url');
const security = require('./security');

let browser;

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

async function getBrowser() {
  if (!browser || !browser.isConnected()) {
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-blink-features=AutomationControlled']
    });
  }
  return browser;
}

async function trySourceApi(html, iframeUrl) {
  const base = new URL(iframeUrl);
  const match = html.match(/openPlayer\s*\(\s*'([^']+)'/);
  if (!match) return [];

  const playList = match[1];
  const sourceUrl = `${base.origin}/source2.php?v=${encodeURIComponent(playList)}`;

  try {
    const b = await getBrowser();
    const ctx = await b.newContext();
    const page = await ctx.newPage();
    const resp = await page.goto(sourceUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
    const text = await resp.text();
    const data = JSON.parse(text);
    await page.close(); await ctx.close();
    if (data.state && data.playlist) {
      return data.playlist
        .filter(item => item.sources && item.sources.length > 0)
        .map(item => item.sources[0].file.replace('m.php', 'master.m3u8'));
    }
  } catch { /* ignore */ }
  return [];
}

async function scrapeSite(pageUrl) {
  if (!security.safeUrlSync(pageUrl)) throw new Error('Geçersiz veya engellenen URL');
  const b = await getBrowser();
  const ctx = await b.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 720 },
    locale: 'tr-TR',
  });

  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
  });

  const page = await ctx.newPage();
  let interceptedUrls = [];

  await page.route('**/*', (route) => {
    if (privateRouteGuard(route)) return;
    const url = route.request().url();
    if (/\.(mp4|m3u8|webm|ogg)(\?|$)/i.test(url)) {
      if (!interceptedUrls.includes(url)) interceptedUrls.push(url);
    }
    route.continue();
  });

  try {
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(2000);

    const html = await page.content();
    if (html.includes('Attention Required') || html.includes('Just a moment')) {
      throw new Error('Cloudflare koruması aşılamıyor');
    }

    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const title = titleMatch ? titleMatch[1].trim() : 'Sayfa';

    const screenshotBuf = await page.screenshot({ type: 'jpeg', quality: 60, fullPage: false });
    const screenshot = screenshotBuf.toString('base64');

    let urls = await page.evaluate(() => {
      const u = [];
      document.querySelectorAll('video[src], video source[src], [src*=".mp4"], [src*=".m3u8"], [src*=".webm"]').forEach(el => {
        if (el.src && el.src.startsWith('http')) u.push(el.src);
      });
      return u;
    });

    urls = [...new Set([...urls, ...interceptedUrls])];

    if (urls.length === 0 && /\.(mp4|m3u8|webm)(\?|$)/i.test(pageUrl)) {
      urls.push(pageUrl);
    }

    if (urls.length === 0) {
      const iframes = await page.locator('iframe').all();
      for (const iframe of iframes) {
        const src = await iframe.getAttribute('src');
        if (!src) continue;
        const fullSrc = new URL(src, pageUrl).href;
        try {
          const iframePage = await ctx.newPage();
          await iframePage.goto(fullSrc, { waitUntil: 'domcontentloaded', timeout: 30000 });
          await iframePage.waitForTimeout(2000);

          const iframeHtml = await iframePage.content();
          if (iframeHtml.includes('Attention Required')) continue;

          const apiResult = await trySourceApi(iframeHtml, fullSrc);
          if (apiResult.length > 0) { urls = apiResult; break; }

          await iframePage.click('body');
          await iframePage.waitForTimeout(2000);

          const afterClick = await iframePage.content();
          const apiAfter = await trySourceApi(afterClick, fullSrc);
          if (apiAfter.length > 0) { urls = apiAfter; break; }

          await iframePage.close();
        } catch { continue; }
      }
    }

    return { title, screenshot, urls };
  } finally {
    await page.close();
    await ctx.close();
  }
}

async function cleanup() {
  if (browser) await browser.close();
}

module.exports = { scrapeSite, findVideoUrl: async (url) => { const r = await scrapeSite(url); return r.urls || []; }, fetchPage: async (url) => { const r = await scrapeSite(url); return r.title ? `<html><head><title>${r.title}</title></head></html>` : ''; }, takeScreenshot: async (url) => { const r = await scrapeSite(url); return r.screenshot; }, cleanup };