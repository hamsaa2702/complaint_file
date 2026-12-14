'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createApplication, hashPassword } = require('../server');

test('one-time email codes stop accepting guesses after five failures', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'resolvetrack-otp-test-'));
  const application = createApplication({
    dbPath: path.join(directory, 'otp.db'),
    evidenceDir: path.join(directory, 'evidence'),
    cookieSecure: false,
    messaging: {
      localTestMode: true,
      emailAvailable: async () => true,
      smsAvailable: async () => false,
      sendEmail: async () => {},
      sendSms: async () => {}
    }
  });
  const server = application.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const email = 'otp-test@example.test';

  async function post(url, body) {
    const response = await fetch(`${baseUrl}${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return { response, body: await response.json() };
  }

  try {
    const registration = await post('/api/auth/register', {
      name: 'OTP Test', email, password: 'Otp-Test9!'
    });
    assert.equal(registration.response.status, 201);
    const wrongCode = String((Number(registration.body.localCode) + 1) % 1000000).padStart(6, '0');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.equal((await post('/api/auth/verify-email', { email, password: 'Otp-Test9!', code: wrongCode })).response.status, 400);
    }
    assert.equal((await post('/api/auth/verify-email', {
      email, password: 'Otp-Test9!', code: registration.body.localCode
    })).response.status, 400);
    const code = application.db.prepare(`
      SELECT attempts, consumed_at FROM auth_codes
      WHERE user_id = (SELECT id FROM users WHERE email = ?)
    `).get(email);
    assert.equal(code.attempts, 5);
    assert.ok(code.consumed_at);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    application.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('email provider outages are explicit and do not activate accounts', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'resolvetrack-provider-test-'));
  const application = createApplication({
    dbPath: path.join(directory, 'provider.db'),
    evidenceDir: path.join(directory, 'evidence'),
    cookieSecure: false,
    messaging: {
      localTestMode: false,
      emailAvailable: async () => false,
      smsAvailable: async () => false,
      sendEmail: async () => { throw new Error('provider unavailable'); },
      sendSms: async () => { throw new Error('provider unavailable'); }
    }
  });
  const server = application.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const meta = await fetch(`${baseUrl}/api/meta`).then((response) => response.json());
    assert.equal(meta.verification.email.available, false);
    const registration = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Provider Test', email: 'provider@example.test', password: 'Provider-Test9!' })
    });
    assert.equal(registration.status, 503);
    assert.equal(registration.headers.get('set-cookie'), null);
    assert.equal((await registration.json()).accountCreated, true);
    assert.equal(
      application.db.prepare('SELECT email_verified_at FROM users WHERE email = ?')
        .get('provider@example.test').email_verified_at,
      null
    );

    const userId = crypto.randomUUID();
    const verifiedAt = new Date().toISOString();
    application.db.prepare(`
      INSERT INTO users (id, email, name, password_hash, role, department, created_at, email_verified_at)
      VALUES (?, ?, ?, ?, 'citizen', NULL, ?, ?)
    `).run(userId, 'delivery@example.test', 'Delivery Test', hashPassword('Delivery-Test9!'), verifiedAt, verifiedAt);
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'delivery@example.test', password: 'Delivery-Test9!' })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const complaint = await fetch(`${baseUrl}/api/complaints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        title: 'Provider outage issue',
        category: 'Other',
        location: 'Ward 1',
        description: 'This complaint must save even if email delivery fails.'
      })
    });
    assert.equal(complaint.status, 201);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const notifications = await fetch(`${baseUrl}/api/notifications`, { headers: { Cookie: cookie } }).then((response) => response.json());
    assert.ok(notifications.some((item) => /optional email delivery failed/.test(item.message)));
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    application.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('failed sign-ins lock temporarily and password-reset requests stay neutral', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'resolvetrack-auth-test-'));
  const application = createApplication({
    dbPath: path.join(directory, 'auth.db'),
    evidenceDir: path.join(directory, 'evidence'),
    cookieSecure: false,
    authCodeSecret: 'test-auth-code-secret-0123456789abcdef',
    messaging: {
      localTestMode: false,
      emailAvailable: async () => true,
      smsAvailable: async () => false,
      sendEmail: async () => {},
      sendSms: async () => {}
    }
  });
  const server = application.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const email = 'lockout@example.test';
  application.db.prepare(`
    INSERT INTO users (id, email, name, password_hash, role, department, created_at, email_verified_at)
    VALUES (?, ?, ?, ?, 'citizen', NULL, ?, ?)
  `).run(crypto.randomUUID(), email, 'Lockout Test', hashPassword('Strong-Test9!'), new Date().toISOString(), new Date().toISOString());

  async function post(url, body) {
    return fetch(`${baseUrl}${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  try {
    const weakRegistration = await post('/api/auth/register', {
      name: 'Weak Password', email: 'weak@example.test', password: 'weak'
    });
    assert.equal(weakRegistration.status, 400);
    assert.equal((await weakRegistration.json()).passwordRequirements.length, 4);

    const knownReset = await post('/api/auth/reset/request', { contact: email });
    const unknownReset = await post('/api/auth/reset/request', { contact: 'missing@example.test' });
    assert.equal(knownReset.status, 200);
    assert.equal(unknownReset.status, 200);
    assert.deepEqual(await knownReset.json(), await unknownReset.json());

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await post('/api/auth/login', { email, password: 'Wrong-Pass9!' });
      assert.equal(response.status, 401);
    }
    assert.equal((await post('/api/auth/login', { email, password: 'Wrong-Pass9!' })).status, 429);
    assert.equal((await post('/api/auth/login', { email, password: 'Strong-Test9!' })).status, 429);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    application.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
