(function () {
  if (document.getElementById('nakuri-panel')) return;

  const serverUrl = 'http://localhost:3000';
  let urls = [];
  const seen = new Set();

  const panel = document.createElement('div');
  panel.id = 'nakuri-panel';
  panel.innerHTML =
    '<div id="nakuri-header" style="display:flex;align-items:center;gap:8px;cursor:move;user-select:none;background:linear-gradient(135deg,#6c5ce7,#a29bfe);padding:10px 14px;border-radius:12px 12px 0 0;color:#fff;font-family:sans-serif">' +
    '<span style="font-size:18px">NAKURİ</span>' +
    '<span id="nakuri-count" style="margin-left:auto;background:rgba(255,255,255,0.2);padding:2px 10px;border-radius:10px;font-size:12px">0 video</span>' +
    '<button id="nakuri-close" style="background:none;border:none;color:#fff;font-size:20px;cursor:pointer;padding:0 4px">&times;</button></div>' +
    '<div id="nakuri-body" style="padding:10px 14px;font-family:sans-serif;font-size:13px;max-height:300px;overflow-y:auto"></div>' +
    '<div id="nakuri-footer" style="display:flex;gap:8px;padding:8px 14px 12px">' +
    '<button id="nakuri-scan-btn" style="flex:1;padding:8px;border:none;border-radius:8px;background:#6c5ce7;color:#fff;cursor:pointer;font-weight:600;font-size:13px;font-family:sans-serif">Tara</button>' +
    '<button id="nakuri-send-btn" style="flex:2;padding:8px;border:none;border-radius:8px;background:#00b894;color:#fff;cursor:pointer;font-weight:600;font-size:13px;font-family:sans-serif" disabled>NAKURİ\'ye Gönder</button></div>';

  Object.assign(panel.style, {
    position: 'fixed',
    top: '20px',
    right: '20px',
    zIndex: 2147483647,
    width: '360px',
    maxWidth: 'calc(100vw - 40px)',
    background: '#1a1a2e',
    color: '#eee',
    borderRadius: '12px',
    boxShadow: '0 8px 40px rgba(0,0,0,0.6)',
    border: '1px solid rgba(108,92,231,0.3)',
    fontFamily: 'sans-serif',
  });

  document.body.appendChild(panel);

  const header = document.getElementById('nakuri-header');
  let dragging = false,
    startX, startY, startLeft, startTop;
  header.addEventListener('mousedown', function (e) {
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    startLeft = parseInt(panel.style.left, 10) || (window.innerWidth - parseInt(panel.style.width) - 20);
    startTop = parseInt(panel.style.top, 10) || 20;
    if (panel.style.right !== 'auto') { panel.style.right = 'auto'; panel.style.left = startLeft + 'px'; }
  });
  document.addEventListener('mousemove', function (e) {
    if (!dragging) return;
    panel.style.left = (startLeft + e.clientX - startX) + 'px';
    panel.style.top = (startTop + e.clientY - startY) + 'px';
  });
  document.addEventListener('mouseup', function () { dragging = false; });

  document.getElementById('nakuri-close').onclick = function () { panel.remove(); };

  const countEl = document.getElementById('nakuri-count');
  const bodyEl = document.getElementById('nakuri-body');
  const scanBtn = document.getElementById('nakuri-scan-btn');
  const sendBtn = document.getElementById('nakuri-send-btn');

  function addUrl(url) {
    if (url && typeof url === 'string' && !seen.has(url) && url.startsWith('http')) {
      seen.add(url);
      urls.push(url);
    }
  }

  function deepScan() {
    // 1. video elements
    document.querySelectorAll('video').forEach(function (v) {
      if (v.src) addUrl(v.src);
      v.querySelectorAll('source').forEach(function (s) { if (s.src) addUrl(s.src); });
      if (v.dataset.src) addUrl(v.dataset.src);
      if (v.dataset.url) addUrl(v.dataset.url);
    });

    // 2. elements with video extensions
    document.querySelectorAll('[src*=".mp4"],[src*=".m3u8"],[src*=".webm"],[data-src*=".mp4"],[data-src*=".m3u8"],[data-src*=".webm"],[href*=".mp4"],[href*=".m3u8"],[href*=".webm"]')
      .forEach(function (el) {
        addUrl(el.src || el.href || el.dataset.src);
      });

    // 3. meta tags
    document.querySelectorAll('meta[property="og:video"],meta[property="og:video:url"],meta[property="og:video:secure_url"],meta[name="twitter:player"],meta[property="twitter:player:stream"]')
      .forEach(function (m) { addUrl(m.content); });

    // 4. link tags
    document.querySelectorAll('link[rel="video_src"],link[rel="alternate"][type*="video"],link[rel="player"]')
      .forEach(function (l) { addUrl(l.href); });

    // 5. JSON-LD
    document.querySelectorAll('script[type="application/ld+json"]').forEach(function (s) {
      try { JSON.stringify(JSON.parse(s.textContent)).replace(/https?:\/\/[^"\'\\\s]+\.(mp4|m3u8|webm)(\?[^"\'\\\s]*)?/gi, function (m) { addUrl(m); }); } catch (e) { }
    });

    // 6. All script contents - regex scan
    var allText = '';
    document.querySelectorAll('script').forEach(function (s) { allText += (s.textContent || '') + '\n'; });
    allText.replace(/(?:src|file|video|url|source|link|playlist|mp4|hls|stream)\s*[=:]\s*["\'`]?(https?:\/\/[^"\'`\s<>]+)["\'`]?\s*(?:[,;\]\}\)\n]|$)/gi,
      function (_, url) { if (/\.(mp4|m3u8|webm|ts)/i.test(url) || /(?:video|hls|stream)/i.test(url)) addUrl(url); });
    allText.replace(/https?:\/\/[^"\'`\s<>]+\.(mp4|m3u8|webm|ts)[^"\'`\s<>]*/gi, function (m) { addUrl(m); });

    // 7. performance API
    try {
      performance.getEntriesByType('resource').forEach(function (e) {
        if (/\.(mp4|m3u8|webm|ts)(\?|$)/i.test(e.name)) addUrl(e.name);
      });
    } catch (e) { }

    // 8. data attributes
    document.querySelectorAll('[data-video],[data-video-url],[data-mp4],[data-hls],[data-stream]')
      .forEach(function (el) {
        addUrl(el.dataset.video || el.dataset.videoUrl || el.dataset.mp4 || el.dataset.hls || el.dataset.stream);
      });

    // 9. iframes (same-origin)
    try {
      document.querySelectorAll('iframe').forEach(function (f) {
        try {
          if (f.contentDocument) {
            f.contentDocument.querySelectorAll('video').forEach(function (v) { addUrl(v.src); });
            f.contentDocument.querySelectorAll('video source').forEach(function (s) { if (s.src) addUrl(s.src); });
          }
        } catch (e) { }
      });
    } catch (e) { }

    // 10. body text for bare URLs
    try {
      (document.body.innerText || '').replace(/https?:\/\/[^\s]+\.(mp4|m3u8|webm)(\?[^\s]*)?/gi, function (m) { addUrl(m); });
    } catch (e) { }
  }

  function updateUI() {
    urls = Array.from(new Set(urls));
    countEl.textContent = urls.length + ' video';
    if (urls.length === 0) {
      bodyEl.innerHTML = '<div style="color:#888;text-align:center;padding:20px 0">Video bulunamadı.<br>Sayfayı kaydırıp tekrar "Tara"ya tıkla.</div>';
      sendBtn.disabled = true;
      sendBtn.style.background = '#555';
    } else {
      var html = urls.map(function (u, i) {
        var name = u.split('/').pop().split('?')[0] || 'video ' + (i + 1);
        var domain = (u.match(/https?:\/\/([^\/]+)/) || [])[1] || '';
        var icon = /m3u8/i.test(u) ? '📡' : '🎬';
        return '<div style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-bottom:1px solid #2d2d4a;font-size:12px;cursor:pointer" onclick="navigator.clipboard.writeText(\'' + u.replace(/'/g, "\\'") + '\')" title="Kopyalamak için tıkla">' +
          '<span>' + icon + '</span>' +
          '<div style="flex:1;min-width:0"><div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + name + '</div><div style="font-size:10px;color:#888">' + domain + '</div></div></div>';
      }).join('');
      bodyEl.innerHTML = '<div style="margin-bottom:6px;color:#888;font-size:11px">Kopyalamak için URL\'e tıkla</div>' + html;
      sendBtn.disabled = false;
      sendBtn.style.background = '#00b894';
    }
  }

  function doScan() {
    bodyEl.innerHTML = '<div style="color:#888;text-align:center;padding:20px 0">Taranıyor...</div>';
    setTimeout(function () {
      deepScan();
      updateUI();
    }, 100);
  }

  function sendToNakuri() {
    sendBtn.disabled = true;
    sendBtn.textContent = 'Gönderiliyor...';
    var x = new XMLHttpRequest();
    x.open('POST', serverUrl + '/api/bookmarklet/import');
    x.setRequestHeader('Content-Type', 'application/json');
    x.onload = function () {
      if (x.status === 200) {
        var d = JSON.parse(x.responseText);
        bodyEl.innerHTML = '<div style="color:#00b894;text-align:center;padding:20px 0">' + d.count + ' video NAKURİ\'ye gönderildi!<br><br><a href="' + serverUrl + '/?bookmarklet=' + d.sessionId + '" target="_blank" style="color:#a29bfe">NAKURİ\'yi aç</a></div>';
        sendBtn.style.display = 'none';
        scanBtn.textContent = 'Tekrar Tara';
      } else {
        bodyEl.innerHTML = '<div style="color:#e74c3c;text-align:center;padding:20px 0">Hata: ' + x.status + '<br><button onclick="sendToNakuri()" style="margin-top:8px;padding:6px 16px;border:none;border-radius:6px;background:#6c5ce7;color:#fff;cursor:pointer">Tekrar Dene</button></div>';
        sendBtn.disabled = false;
        sendBtn.textContent = 'NAKURİ\'ye Gönder';
      }
    };
    x.onerror = function () {
      bodyEl.innerHTML = '<div style="color:#e74c3c;text-align:center;padding:20px 0">Sunucuya bağlanılamadı<br><small>' + serverUrl + '</small><br><button onclick="sendToNakuri()" style="margin-top:8px;padding:6px 16px;border:none;border-radius:6px;background:#6c5ce7;color:#fff;cursor:pointer">Tekrar Dene</button></div>';
      sendBtn.disabled = false;
      sendBtn.textContent = 'NAKURİ\'ye Gönder';
    };
    x.send(JSON.stringify({ urls: urls, pageUrl: location.href, title: document.title }));
  }

  scanBtn.onclick = doScan;
  sendBtn.onclick = sendToNakuri;

  doScan();

  // Network monitor mode - watch for 5 seconds
  var origOpen = XMLHttpRequest.prototype.open;
  var origFetch = window.fetch;

  XMLHttpRequest.prototype.open = function (method, url) {
    this._nakuriUrl = url;
    return origOpen.apply(this, arguments);
  };

  var origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    if (this._nakuriUrl) {
      var url = typeof this._nakuriUrl === 'string' ? this._nakuriUrl : '';
      if (/\.(mp4|m3u8|webm|ts)(\?|$)/i.test(url)) addUrl(url.startsWith('http') ? url : window.location.origin + url);
    }
    var self = this;
    var origReady = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseURL');
    this.addEventListener('load', function () {
      try {
        var respUrl = self.responseURL;
        if (respUrl && /\.(mp4|m3u8|webm|ts)(\?|$)/i.test(respUrl)) addUrl(respUrl);
      } catch (e) { }
    });
    return origSend.apply(this, arguments);
  };

  if (window.fetch) {
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      if (url && /\.(mp4|m3u8|webm|ts)(\?|$)/i.test(url)) addUrl(url.startsWith('http') ? url : window.location.origin + url);
      return origFetch.apply(this, arguments).then(function (response) {
        if (response.url && /\.(mp4|m3u8|webm|ts)(\?|$)/i.test(response.url)) addUrl(response.url);
        return response;
      });
    };
  }

  setTimeout(function () {
    updateUI();
    // Restore XHR
    if (!window._nakuriRestored) {
      XMLHttpRequest.prototype.open = origOpen;
      XMLHttpRequest.prototype.send = origSend;
      if (window.fetch && origFetch) window.fetch = origFetch;
      window._nakuriRestored = true;
    }
  }, 6000);
})();
