'use strict';

const nodemailer = require('nodemailer');

function createMessagingService(env = process.env) {
  const localTestMode = env.NODE_ENV !== 'production' && env.AUTH_EMAIL_MODE === 'local-test';
  const smtpValues = [env.SMTP_HOST, env.SMTP_USER, env.SMTP_PASS, env.EMAIL_FROM];
  const smtpConfigured = smtpValues.every(Boolean) && Number(env.SMTP_PORT) > 0;
  const twilioConfigured = Boolean(
    env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_MESSAGING_SERVICE_SID
  );
  const transporter = smtpConfigured
    ? nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT),
      secure: env.SMTP_SECURE === 'true',
      requireTLS: env.SMTP_SECURE !== 'true',
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 10000
    })
    : null;
  const statusCache = { email: null, emailUntil: 0, sms: null, smsUntil: 0 };

  async function emailAvailable() {
    if (localTestMode) return true;
    if (!transporter) return false;
    if (statusCache.emailUntil > Date.now()) return statusCache.email;
    try {
      statusCache.email = await transporter.verify();
    } catch {
      statusCache.email = false;
    }
    statusCache.emailUntil = Date.now() + 60000;
    return statusCache.email;
  }

  async function smsAvailable() {
    if (!twilioConfigured) return false;
    if (statusCache.smsUntil > Date.now()) return statusCache.sms;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const response = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID)}/Messaging/Services/${encodeURIComponent(env.TWILIO_MESSAGING_SERVICE_SID)}.json`,
        {
          headers: {
            Authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64')}`
          },
          signal: controller.signal
        }
      );
      clearTimeout(timeout);
      statusCache.sms = response.ok;
    } catch {
      statusCache.sms = false;
    }
    statusCache.smsUntil = Date.now() + 60000;
    return statusCache.sms;
  }

  async function sendEmail(to, subject, text, headers = {}) {
    if (!(await emailAvailable()) || !transporter) {
      const error = new Error('Email provider is not configured or available.');
      error.code = 'EMAIL_UNAVAILABLE';
      throw error;
    }
    try {
      await transporter.sendMail({ from: env.EMAIL_FROM, to, subject, text, headers });
    } catch {
      statusCache.email = false;
      statusCache.emailUntil = 0;
      const error = new Error('Email delivery failed.');
      error.code = 'EMAIL_DELIVERY_FAILED';
      throw error;
    }
  }

  async function sendSms(to, message) {
    if (!(await smsAvailable())) {
      const error = new Error('SMS provider is not configured or available.');
      error.code = 'SMS_UNAVAILABLE';
      throw error;
    }
    const body = new URLSearchParams({
      To: to,
      MessagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID,
      Body: message
    });
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      const response = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID)}/Messages.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body,
          signal: controller.signal
        }
      );
      clearTimeout(timeout);
      if (!response.ok) throw new Error('SMS delivery failed.');
    } catch {
      statusCache.sms = false;
      statusCache.smsUntil = 0;
      const error = new Error('SMS delivery failed.');
      error.code = 'SMS_DELIVERY_FAILED';
      throw error;
    }
  }

  return {
    localTestMode,
    emailAvailable,
    smsAvailable,
    sendEmail,
    sendSms
  };
}

module.exports = { createMessagingService };
