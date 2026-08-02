const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const DB_FILE = path.join(__dirname, '..', 'nakuri.db');
const LEGACY_USERS_FILE = path.join(__dirname, '..', 'users.json');

const db = new DatabaseSync(DB_FILE);

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'free',
    email_verified INTEGER NOT NULL DEFAULT 0,
    subscription_id TEXT,
    subscription_status TEXT,
    subscription_expires_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS tokens (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    type TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    used INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS usage_log (
    user_id TEXT NOT NULL,
    date TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, date)
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    action TEXT NOT NULL,
    detail TEXT,
    ip TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS login_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    ip TEXT,
    success INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

function addColumn(table, column, def) {
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  } catch {}
}

addColumn('users', 'security_version', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'last_login_at', 'TEXT');

function migrateLegacyUsers() {
  if (!fs.existsSync(LEGACY_USERS_FILE)) return;
  let legacy;
  try {
    legacy = JSON.parse(fs.readFileSync(LEGACY_USERS_FILE, 'utf-8'));
  } catch { return; }
  if (!Array.isArray(legacy) || legacy.length === 0) return;

  const existing = new Set(db.prepare('SELECT id FROM users').all().map(r => r.id));
  const insert = db.prepare(`
    INSERT OR IGNORE INTO users (id, username, email, password, role, email_verified, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const addUsage = db.prepare(`
    INSERT INTO usage_log (user_id, date, count) VALUES (?, ?, ?)
    ON CONFLICT(user_id, date) DO UPDATE SET count = count + excluded.count
  `);
  for (const u of legacy) {
    if (!u.id || existing.has(u.id)) continue;
    insert.run(u.id, u.username, u.email, u.password, 'free', 1,
      (u.createdAt ? new Date(u.createdAt).toISOString().replace('T', ' ').slice(0, 19) : new Date().toISOString().slice(0, 19)));
    if (u.downloadCount) {
      const today = new Date().toISOString().slice(0, 10);
      addUsage.run(u.id, today, u.downloadCount);
    }
  }
  try { fs.renameSync(LEGACY_USERS_FILE, LEGACY_USERS_FILE + '.migrated'); } catch {}
  console.log('[db] Kullanıcılar SQLite a taşındı');
}
migrateLegacyUsers();

function mapUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    role: row.role,
    emailVerified: !!row.email_verified,
    subscriptionId: row.subscription_id,
    subscriptionStatus: row.subscription_status,
    subscriptionExpiresAt: row.subscription_expires_at,
    securityVersion: row.security_version || 0,
    createdAt: row.created_at,
  };
}

function securityVersionOf(id) {
  const row = db.prepare('SELECT security_version FROM users WHERE id = ?').get(id);
  return row ? (row.security_version || 0) : 0;
}

function incrementSecurityVersion(id) {
  db.prepare('UPDATE users SET security_version = security_version + 1 WHERE id = ?').run(id);
}

function updateLastLogin(id) {
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?')
    .run(new Date().toISOString().replace('T', ' ').slice(0, 19), id);
}

function logAudit({ userId = null, action, detail = '', ip = null }) {
  try {
    db.prepare('INSERT INTO audit_log (user_id, action, detail, ip) VALUES (?, ?, ?, ?)')
      .run(userId, action, String(detail).slice(0, 500), ip);
  } catch {}
}

function listAudit(limit = 100) {
  return db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
}

const findUserById = (id) => mapUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
const findUserByEmail = (email) => mapUser(db.prepare('SELECT * FROM users WHERE email = ?').get(email));
const findUserByUsername = (username) => mapUser(db.prepare('SELECT * FROM users WHERE username = ?').get(username));

function findUserWithPasswordById(id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

function createUser({ id, username, email, passwordHash, role = 'free' }) {
  db.prepare(`
    INSERT INTO users (id, username, email, password, role, email_verified, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `).run(id, username, email, passwordHash, role, new Date().toISOString().replace('T', ' ').slice(0, 19));
  return findUserById(id);
}

function updateUserPassword(id, passwordHash) {
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(passwordHash, id);
}

function setEmailVerified(id, verified = 1) {
  db.prepare('UPDATE users SET email_verified = ? WHERE id = ?').run(verified, id);
}

function setUserRole(id, role) {
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
}

function setSubscription(id, { subscriptionId, status, expiresAt }) {
  db.prepare(`
    UPDATE users SET subscription_id = ?, subscription_status = ?, subscription_expires_at = ?
    WHERE id = ?
  `).run(subscriptionId, status, expiresAt, id);
}

function isPremium(user) {
  if (!user) return false;
  if (user.subscriptionStatus === 'active' && user.subscriptionExpiresAt && new Date(user.subscriptionExpiresAt) > new Date()) {
    return true;
  }
  if (user.role === 'premium' || user.role === 'admin') {
    if (user.subscriptionExpiresAt && new Date(user.subscriptionExpiresAt) < new Date()) return false;
    return true;
  }
  return false;
}

function deleteUser(id) {
  db.prepare('DELETE FROM tokens WHERE user_id = ?').run(id);
  db.prepare('DELETE FROM usage_log WHERE user_id = ?').run(id);
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
}

function listUsers(limit = 100, offset = 0) {
  const rows = db.prepare('SELECT * FROM users ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset);
  return rows.map(mapUser);
}

function createToken({ token, userId, type, expiresAt }) {
  db.prepare('INSERT INTO tokens (token, user_id, type, expires_at) VALUES (?, ?, ?, ?)')
    .run(token, userId, type, expiresAt);
}

function findToken(token) {
  return db.prepare('SELECT * FROM tokens WHERE token = ?').get(token);
}

function consumeToken(token) {
  db.prepare('UPDATE tokens SET used = 1 WHERE token = ?').run(token);
}

function getUsageToday(userId) {
  const today = new Date().toISOString().slice(0, 10);
  const row = db.prepare('SELECT count FROM usage_log WHERE user_id = ? AND date = ?').get(userId, today);
  return row ? row.count : 0;
}

function recordDownload(userId) {
  const today = new Date().toISOString().slice(0, 10);
  db.prepare(`
    INSERT INTO usage_log (user_id, date, count) VALUES (?, ?, 1)
    ON CONFLICT(user_id, date) DO UPDATE SET count = count + 1
  `).run(userId, today);
}

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}

function recordLoginAttempt({ email, ip, success }) {
  try {
    db.prepare('INSERT INTO login_attempts (email, ip, success) VALUES (?, ?, ?)')
      .run(String(email || '').toLowerCase().slice(0, 200), ip || null, success ? 1 : 0);
  } catch {}
}

function getRecentFailedAttempts({ email, ip, windowMs = 15 * 60 * 1000 }) {
  const since = new Date(Date.now() - windowMs).toISOString().replace('T', ' ').slice(0, 19);
  const norm = String(email || '').toLowerCase().slice(0, 200);
  const byEmail = db.prepare(
    'SELECT COUNT(*) AS c FROM login_attempts WHERE email = ? AND success = 0 AND created_at >= ?'
  ).get(norm, since);
  const byIp = ip ? db.prepare(
    'SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ? AND success = 0 AND created_at >= ?'
  ).get(ip, since) : { c: 0 };
  return { byEmail: byEmail.c, byIp: byIp.c };
}

module.exports = {
  db,
  findUserById,
  findUserByEmail,
  findUserByUsername,
  findUserWithPasswordById,
  createUser,
  updateUserPassword,
  setEmailVerified,
  setUserRole,
  setSubscription,
  isPremium,
  deleteUser,
  listUsers,
  securityVersionOf,
  incrementSecurityVersion,
  updateLastLogin,
  logAudit,
  listAudit,
  createToken,
  findToken,
  consumeToken,
  getUsageToday,
  recordDownload,
  getSetting,
  setSetting,
  recordLoginAttempt,
  getRecentFailedAttempts,
};
