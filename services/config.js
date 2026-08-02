require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const crypto = require('crypto');

const env = process.env.NODE_ENV || 'development';

const config = {
  env,
  port: parseInt(process.env.PORT || '3000', 10),
  jwtSecret: process.env.JWT_SECRET || crypto.randomBytes(48).toString('hex'),
  jwtExpires: process.env.JWT_EXPIRES || '7d',
  baseUrl: process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`,
  trustProxy: process.env.TRUST_PROXY === 'true' ? 1 : 0,
  ownerEmail: (process.env.OWNER_EMAIL || '').toLowerCase().trim(),
  emailProvider: process.env.EMAIL_PROVIDER || 'console',
  emailApiKey: process.env.EMAIL_API_KEY || '',
  emailFrom: process.env.EMAIL_FROM || 'NAKURİDOWNLOADER <no-reply@nakuri.com>',
  paymentProvider: process.env.PAYMENT_PROVIDER || 'stub',
  uploadMaxSize: parseInt(process.env.UPLOAD_MAX_SIZE_MB || '5000', 10) * 1024 * 1024,
  freeQuota: {
    downloadsPerDay: parseInt(process.env.FREE_DOWNLOADS_PER_DAY || '3', 10),
    maxQuality: process.env.FREE_MAX_QUALITY || '720',
  },
  premiumQuota: {
    downloadsPerDay: parseInt(process.env.PREMIUM_DOWNLOADS_PER_DAY || '1000', 10),
    maxQuality: process.env.PREMIUM_MAX_QUALITY || '2160',
  },
};

if (!process.env.JWT_SECRET) {
  console.warn('[config] UYARI: JWT_SECRET tanımlı değil. Rastgele üretildi; sunucu yeniden başlatılınca oturumlar geçersiz olur.');
}

module.exports = config;
