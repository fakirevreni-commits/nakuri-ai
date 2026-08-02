const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const { sendEmail } = require('./email');

const LOGIN_MAX_ATTEMPTS_EMAIL = 8;
const LOGIN_MAX_ATTEMPTS_IP = 25;
const LOGIN_LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
const DUMMY_HASH = '$2a$10$CwTycUXWue0Thq9StjUM0uJ8.DC1.6hP6Y1Q8g6wQ0Y8j8G8Y8j8G';

function passwordMeetsPolicy(pw) {
  if (typeof pw !== 'string') return false;
  if (pw.length < 8 || pw.length > 128) return false;
  let classes = 0;
  if (/[a-z]/.test(pw)) classes++;
  if (/[A-Z]/.test(pw)) classes++;
  if (/[0-9]/.test(pw)) classes++;
  if (/[^A-Za-z0-9]/.test(pw)) classes++;
  return classes >= 3;
}

function generateToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username, email: user.email, sv: user.securityVersion || 0 },
    config.jwtSecret,
    { expiresIn: config.jwtExpires }
  );
}

function authCookieOptions() {
  const isLocal = /^https?:\/\/(localhost|127\.|::1)/i.test(config.baseUrl);
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.env === 'production' && !isLocal,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  };
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    role: user.role,
    emailVerified: user.emailVerified,
    subscriptionStatus: user.subscriptionStatus,
    subscriptionExpiresAt: user.subscriptionExpiresAt,
    premium: db.isPremium(user),
    downloadCount: db.getUsageToday(user.id),
    freeQuota: config.freeQuota,
    premiumQuota: config.premiumQuota,
    createdAt: user.createdAt,
  };
}

async function registerUser(username, email, password, role = 'free') {
  if (!username || !email || !password) throw new Error('Kullanıcı adı, e-posta ve şifre gerekli');
  if (!passwordMeetsPolicy(password)) {
    throw new Error('Şifre en az 8 karakter olmalı ve en az 3 farklı karakter sınıfı (küçük harf, büyük harf, rakam, simge) içermeli');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Geçerli bir e-posta girin');
  if (typeof username !== 'string' || username.trim().length < 3 || username.length > 32) {
    throw new Error('Kullanıcı adı 3-32 karakter olmalı');
  }
  if (!/^[\p{L}\p{N}_.\-]+$/u.test(username.trim())) {
    throw new Error('Kullanıcı adında geçersiz karakter var');
  }

  if (db.findUserByEmail(email)) throw new Error('Bu e-posta adresi zaten kayıtlı');
  if (db.findUserByUsername(username)) throw new Error('Bu kullanıcı adı zaten alınmış');

  const id = crypto.randomBytes(9).toString('base64url');
  const passwordHash = await bcrypt.hash(password, 10);
  const user = db.createUser({ id, username, email, passwordHash, role });
  db.logAudit({ userId: id, action: 'register', detail: `Yeni kayıt: ${username} (${email})` });

  const token = crypto.randomBytes(32).toString('hex');
  db.createToken({ token, userId: id, type: 'verify_email', expiresAt: Date.now() + 24 * 3600 * 1000 });

  const verifyUrl = `${config.baseUrl}/verify-email?token=${token}`;
  await sendEmail({
    to: email,
    subject: 'NAKURİDOWNLOADER - E-postanı doğrula',
    html: `<p>Merhaba ${username},</p><p>Hesabını aktifleştirmek için linke tıkla:</p>
      <p><a href="${verifyUrl}">E-postamı doğrula</a></p><p>Bu link 24 saat geçerlidir.</p>`,
  }).catch(err => console.error('[email] Doğrulama maili gönderilemedi:', err.message));

  return { token: generateToken(user), user: publicUser(db.findUserById(id)) };
}

async function loginUser(email, password, ip = null) {
  if (!email || !password) throw new Error('E-posta ve şifre gerekli');
  const norm = String(email).toLowerCase().trim();

  const recent = db.getRecentFailedAttempts({ email: norm, ip, windowMs: LOGIN_LOCKOUT_WINDOW_MS });
  if (recent.byEmail >= LOGIN_MAX_ATTEMPTS_EMAIL || recent.byIp >= LOGIN_MAX_ATTEMPTS_IP) {
    db.logAudit({ userId: null, action: 'login_lockout', detail: `Engellendi: ${norm}`, ip });
    throw new Error('Çok fazla başarısız deneme. Lütfen 15 dakika sonra tekrar dene.');
  }

  const user = db.findUserWithPasswordById(db.findUserByEmail(norm)?.id || '');

  let valid;
  if (!user) {
    await bcrypt.compare(password, DUMMY_HASH);
    valid = false;
  } else if (user.password.startsWith('google_oauth_')) {
    valid = false;
  } else {
    valid = await bcrypt.compare(password, user.password);
  }

  if (!valid) {
    db.recordLoginAttempt({ email: norm, ip, success: false });
    if (user) db.logAudit({ userId: user.id, action: 'login_failed', detail: 'Hatalı şifre denemesi', ip });
    throw new Error('E-posta veya şifre hatalı');
  }

  db.recordLoginAttempt({ email: norm, ip, success: true });
  db.updateLastLogin(user.id);
  db.logAudit({ userId: user.id, action: 'login', detail: 'Başarılı giriş', ip });
  return { token: generateToken(user), user: publicUser(db.findUserById(user.id)) };
}

function verifyEmail(token) {
  const row = db.findToken(token);
  if (!row || row.type !== 'verify_email' || row.used) throw new Error('Geçersiz veya kullanılmış doğrulama linki');
  if (row.expires_at < Date.now()) throw new Error('Doğrulama linkinin süresi dolmuş');
  db.setEmailVerified(row.user_id, 1);
  db.consumeToken(token);
  db.logAudit({ userId: row.user_id, action: 'verify_email', detail: 'E-posta doğrulandı' });
  return { success: true };
}

async function requestPasswordReset(email) {
  const user = db.findUserByEmail(email);
  if (!user) return { success: true };
  const token = crypto.randomBytes(32).toString('hex');
  db.createToken({ token, userId: user.id, type: 'reset_password', expiresAt: Date.now() + 3600 * 1000 });
  db.logAudit({ userId: user.id, action: 'forgot_password', detail: 'Şifre sıfırlama isteği' });
  const resetUrl = `${config.baseUrl}/reset-password?token=${token}`;
  await sendEmail({
    to: email,
    subject: 'NAKURİDOWNLOADER - Şifre sıfırlama',
    html: `<p>Şifreni sıfırlamak için:</p><p><a href="${resetUrl}">Şifremi sıfırla</a></p>
      <p>Bu link 1 saat geçerlidir. Talepte bulunmadıysan bu maili yok say.</p>`,
  }).catch(err => console.error('[email] Reset maili gönderilemedi:', err.message));
  return { success: true };
}

async function resetPassword(token, newPassword) {
  const row = db.findToken(token);
  if (!row || row.type !== 'reset_password' || row.used) throw new Error('Geçersiz veya kullanılmış link');
  if (row.expires_at < Date.now()) throw new Error('Linkin süresi dolmuş');
  if (!newPassword || newPassword.length < 8) throw new Error('Şifre en az 8 karakter olmalı');
  if (!passwordMeetsPolicy(newPassword)) {
    throw new Error('Şifre en az 8 karakter olmalı ve en az 3 farklı karakter sınıfı içermeli');
  }
  const passwordHash = await bcrypt.hash(newPassword, 10);
  db.updateUserPassword(row.user_id, passwordHash);
  db.incrementSecurityVersion(row.user_id);
  db.consumeToken(token);
  db.logAudit({ userId: row.user_id, action: 'reset_password', detail: 'Şifre sıfırlandı' });
  return { success: true };
}

function verifyToken(token) {
  try {
    return jwt.verify(token, config.jwtSecret);
  } catch {
    return null;
  }
}

function extractToken(req) {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) return header.split(' ')[1];
  if (req.cookies && req.cookies.nakuri_token) return req.cookies.nakuri_token;
  return null;
}

function authMiddleware(req, res, next) {
  const token = extractToken(req);
  if (!token) return res.status(401).json({ error: 'Oturum gerekli' });
  const decoded = verifyToken(token);
  if (!decoded) return res.status(401).json({ error: 'Geçersiz veya süresi dolmuş oturum' });
  const user = db.findUserById(decoded.id);
  if (!user) return res.status(401).json({ error: 'Kullanıcı bulunamadı' });
  if ((decoded.sv || 0) !== user.securityVersion) {
    return res.status(401).json({ error: 'Oturum geçersiz. Tekrar giriş yap.' });
  }
  req.user = user;
  next();
}

function authOptional(req, _res, next) {
  const token = extractToken(req);
  if (token) {
    const decoded = verifyToken(token);
    if (decoded) {
      const user = db.findUserById(decoded.id);
      if (user && (decoded.sv || 0) === user.securityVersion) req.user = user;
    }
  }
  next();
}

function requireVerified(req, res, next) {
  if (req.user && !req.user.emailVerified) {
    return res.status(403).json({ error: 'E-postanı doğrulamadan indiremezsin. Mailini kontrol et.' });
  }
  next();
}

module.exports = {
  registerUser,
  loginUser,
  verifyEmail,
  requestPasswordReset,
  resetPassword,
  verifyToken,
  authMiddleware,
  authOptional,
  requireVerified,
  publicUser,
  authCookieOptions,
};
