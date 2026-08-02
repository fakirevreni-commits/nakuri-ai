const config = require('./config');

async function sendEmail({ to, subject, html }) {
  if (config.emailProvider === 'brevo') {
    return sendBrevo(to, subject, html);
  }
  if (config.emailProvider === 'mailgun') {
    return sendMailgun(to, subject, html);
  }
  const verifyMatch = html.match(/(https?:\/\/[^\s"'<>]+\/verify-email\?token=[a-f0-9]+)/);
  const resetMatch = html.match(/(https?:\/\/[^\s"'<>]+\/reset-password\?token=[a-f0-9]+)/);
  const link = verifyMatch ? verifyMatch[1] : (resetMatch ? resetMatch[1] : null);
  console.log(`[email] (console fallback) -> ${to} | ${subject}`);
  console.log(`[email] İçerik: ${html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 250)}`);
  if (link) console.log(`[email] LİNK: ${link}`);
  return true;
}

async function sendBrevo(to, subject, html) {
  if (!config.emailApiKey) throw new Error('BREVO_API_KEY tanımlı değil');
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': config.emailApiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sender: { email: config.emailFrom },
      to: [{ email: to }],
      subject,
      htmlContent: html,
    }),
  });
  if (!res.ok) throw new Error('Brevo hata: ' + (await res.text()).slice(0, 200));
  return true;
}

async function sendMailgun(to, subject, html) {
  const [domain, apiKey] = (config.emailApiKey || '').split('|');
  if (!domain || !apiKey) throw new Error('EMAIL_API_KEY "domain|apiKey" biçiminde olmalı');
  const body = new URLSearchParams({ from: config.emailFrom, to, subject, html });
  const res = await fetch(`https://api.mailgun.net/v3/${domain}/messages`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`api:${apiKey}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  if (!res.ok) throw new Error('Mailgun hata: ' + (await res.text()).slice(0, 200));
  return true;
}

module.exports = { sendEmail };
