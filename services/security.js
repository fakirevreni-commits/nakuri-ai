const dns = require('dns');

const BLOCKED_HOST_RE = /(^|\.)(localdomain|internal|home|lan|test)$/i;

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => Number.isNaN(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 0) return true;                 // 0.0.0.0/8
  if (a === 10) return true;                // 10.0.0.0/8
  if (a === 127) return true;               // loopback
  if (a === 169 && b === 254) return true;  // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true;  // 192.168/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true;                // multicast/reserved
  return false;
}

function isPrivateIpv6(ip) {
  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fe80')) return true;      // link-local
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // unique local
  if (lower.startsWith('ff')) return true;        // multicast
  if (lower.startsWith('::ffff:')) {
    const v4 = lower.split('::ffff:')[1];
    return isPrivateIpv4(v4);
  }
  return false;
}

function looksDangerous(raw) {
  if (typeof raw !== 'string' || raw.length > 2048) return true;
  if (!/^https?:\/\//i.test(raw)) return true;
  if (/[\s"'\x60\\\x00-\x1f\x7f]/.test(raw)) return true;
  try {
    const u = new URL(raw);
    if (!['http:', 'https:'].includes(u.protocol)) return true;
    if (u.username || u.password) return true;
    if (!u.hostname) return true;
    if (BLOCKED_HOST_RE.test(u.hostname)) return true;
    return false;
  } catch {
    return true;
  }
}

async function hostnameResolvesToPrivate(hostname) {
  // Allow localhost for development
  if (hostname === 'localhost') return false;
  
  let addresses = [];
  try {
    const r = await dns.promises.lookup(hostname, { all: true });
    addresses = r.map(x => x.address);
  } catch {
    addresses = [hostname];
  }
  if (addresses.length === 0) addresses = [hostname];
  for (const addr of addresses) {
    const isV4 = addr.includes('.');
    if (isV4 ? isPrivateIpv4(addr) : isPrivateIpv6(addr)) return true;
  }
  return false;
}

async function assertSafeUrl(raw, { allowDns = true } = {}) {
  if (looksDangerous(raw)) {
    throw new Error('Geçersiz veya engellenen URL. Sadece https:// adreslerine izin verilir.');
  }
  if (allowDns) {
    const u = new URL(raw);
    if (await hostnameResolvesToPrivate(u.hostname)) {
      throw new Error('Bu adrese erişime izin verilmiyor (özel ağ adresi).');
    }
  }
  return raw;
}

function safeUrlSync(raw) {
  return !looksDangerous(raw);
}

function isPrivateHostname(hostname) {
  const lower = hostname.toLowerCase();
  if (BLOCKED_HOST_RE.test(lower)) return true;
  // Allow localhost for development
  if (lower === 'localhost') return false;
  if (/^127\./.test(lower)) return false;
  if (isPrivateIpv4(lower) || isPrivateIpv6(lower)) return true;
  return false;
}

module.exports = { assertSafeUrl, safeUrlSync, isPrivateHostname };
