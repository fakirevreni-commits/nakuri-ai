const config = require('./config');
const db = require('./db');

const PLANS = {
  premium_monthly: { id: 'premium_monthly', name: 'Premium Aylık', price: 149, currency: 'TRY', period: 'month' },
  premium_yearly: { id: 'premium_yearly', name: 'Premium Yıllık', price: 999, currency: 'TRY', period: 'year' },
};

function getPlans() {
  return Object.values(PLANS);
}

async function createCheckout({ user, planId }) {
  const plan = PLANS[planId];
  if (!plan) throw new Error('Geçersiz plan');

  if (config.paymentProvider === 'stub') {
    const sessionId = require('crypto').randomBytes(16).toString('hex');
    const expiresAt = new Date();
    if (plan.period === 'year') expiresAt.setFullYear(expiresAt.getFullYear() + 1);
    else expiresAt.setMonth(expiresAt.getMonth() + 1);

    db.setSubscription(user.id, {
      subscriptionId: `stub_${sessionId}`,
      status: 'active',
      expiresAt: expiresAt.toISOString(),
    });
    return {
      checkoutUrl: null,
      demo: true,
      message: `Stub ödeme: "${plan.name}" aktifleştirildi (sahte). ${expiresAt.toISOString().slice(0, 10)} tarihine kadar geçerli.`,
    };
  }

  throw new Error(`Ödeme sağlayıcısı yapılandırılmadı: ${config.paymentProvider}. Gerçek entegrasyon eklenmeli.`);
}

async function handleWebhook(payload, signature) {
  if (config.paymentProvider === 'stub') {
    const { userId, status, expiresAt } = payload || {};
    if (!userId) throw new Error('userId gerekli');
    db.setSubscription(userId, {
      subscriptionId: `stub_${Date.now()}`,
      status: status || 'active',
      expiresAt: expiresAt || new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
    });
    return { ok: true };
  }
  throw new Error('Webhook yapılandırması yok');
}

module.exports = { getPlans, createCheckout, handleWebhook };
