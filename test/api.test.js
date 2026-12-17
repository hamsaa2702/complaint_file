'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Database = require('better-sqlite3');
const { createApplication, hashPassword } = require('../server');

test('authentication, scoped complaint workflows, evidence, and reports', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'resolvetrack-test-'));
  const databasePath = path.join(directory, 'legacy.db');
  const evidenceDir = path.join(directory, 'evidence');
  assert.throws(() => createApplication({
    dbPath: path.join(__dirname, '..', 'squid4', 'must-not-be-public.db'),
    evidenceDir: path.join(directory, 'public-path-check'),
    env: { NODE_ENV: 'test' }
  }), /outside the publicly served website directory/);
  const legacyDb = new Database(databasePath);
  legacyDb.exec(`
    CREATE TABLE complaints (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL, department TEXT NOT NULL,
      location TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL,
      assigned TEXT NOT NULL, contact TEXT, evidence TEXT NOT NULL DEFAULT '[]',
      history TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )
  `);
  legacyDb.prepare(`
    INSERT INTO complaints (
      id, title, category, department, location, description, status, assigned, contact,
      evidence, history, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'CMP-LEGACY', 'Existing record', 'Road damage', 'Municipal / Public Works',
    'Old street', 'Legacy complaint record', 'Submitted', 'Unassigned', '',
    '[]', JSON.stringify([{ title: 'Imported update', note: 'History preserved', by: 'Old staff', at: '2024-01-02T00:00:00.000Z' }]),
    '2024-01-01T00:00:00.000Z', '2024-01-02T00:00:00.000Z'
  );
  legacyDb.exec(`
    CREATE TABLE evidence (
      id TEXT PRIMARY KEY, complaint_id TEXT NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
      original_name TEXT NOT NULL, mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL,
      storage_name TEXT NOT NULL, created_at TEXT NOT NULL
    )
  `);
  legacyDb.prepare(`
    INSERT INTO evidence (id, complaint_id, original_name, mime_type, size_bytes, storage_name, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    'legacy-evidence', 'CMP-LEGACY', 'legacy-proof.png', 'image/png', 1,
    'legacy-proof.png', '2024-01-02T00:00:00.000Z'
  );
  legacyDb.close();

  const outboundMessages = [];
  const application = createApplication({
    dbPath: databasePath,
    evidenceDir,
    cookieSecure: false,
    responseTargetHours: 24,
    maxEvidenceStorageBytes: 9,
    authCodeSecret: 'test-auth-code-secret-0123456789abcdef',
    env: { NODE_ENV: 'test', APP_BASE_URL: 'https://portal.example.test' },
    messaging: {
      localTestMode: true,
      emailAvailable: async () => true,
      smsAvailable: async () => true,
      sendEmail: async (to, subject, text, headers) => outboundMessages.push({ channel: 'email', to, subject, text, headers }),
      sendSms: async (to, text) => outboundMessages.push({ channel: 'sms', to, text })
    }
  });
  const migratedEvidenceColumns = application.db.prepare('PRAGMA table_info(evidence)').all();
  assert.ok(migratedEvidenceColumns.some((column) => column.name === 'description'));
  const preservedEvidence = application.db.prepare('SELECT original_name, description FROM evidence WHERE id = ?')
    .get('legacy-evidence');
  assert.equal(preservedEvidence.original_name, 'legacy-proof.png');
  assert.equal(preservedEvidence.description, null);
  const server = application.app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  function addUser(email, role, department = null) {
    application.db.prepare(`
      INSERT INTO users (id, email, name, password_hash, role, department, created_at, email_verified_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(), email, email.split('@')[0], hashPassword('a-secure-test-password'),
      role, department, new Date().toISOString(), new Date().toISOString()
    );
  }

  async function request(url, options = {}, cookie = '') {
    const headers = new Headers(options.headers || {});
    if (cookie) headers.set('Cookie', cookie);
    if (options.body && typeof options.body === 'string') headers.set('Content-Type', 'application/json');
    const response = await fetch(`${baseUrl}${url}`, { ...options, headers });
    const body = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
    return { response, body };
  }

  async function login(email, password = 'a-secure-test-password') {
    const { response, body } = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password })
    });
    assert.equal(response.status, 200);
    if (body.requiresCode) {
      assert.equal(response.headers.get('set-cookie'), null);
      const verified = await request('/api/auth/verify-admin', {
        method: 'POST',
        body: JSON.stringify({ email, code: body.localCode })
      });
      assert.equal(verified.response.status, 200);
      return { cookie: verified.response.headers.get('set-cookie').split(';')[0], body: verified.body };
    }
    return { cookie: response.headers.get('set-cookie').split(';')[0], body };
  }

  try {
    addUser('staff-water@example.test', 'staff', 'Water Supply Department');
    addUser('staff-road@example.test', 'staff', 'Municipal / Public Works');
    addUser('admin@example.test', 'admin');

    const metaResponse = await request('/api/meta');
    assert.equal(metaResponse.response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(metaResponse.response.headers.get('x-frame-options'), 'DENY');
    assert.equal(metaResponse.response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.match(metaResponse.response.headers.get('content-security-policy'), /script-src 'self'/);
    assert.match(metaResponse.response.headers.get('content-security-policy'), /style-src 'self' 'unsafe-inline'/);

    const unauthorized = await request('/api/complaints');
    assert.equal(unauthorized.response.status, 401);

    const registration = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Test Citizen', email: 'citizen@example.test', password: 'Citizen-Test9!'
      })
    });
    assert.equal(registration.response.status, 201);
    assert.equal(registration.response.headers.get('set-cookie'), null);
    assert.equal(application.db.prepare('SELECT email_verified_at FROM users WHERE email = ?').get('citizen@example.test').email_verified_at, null);
    assert.notEqual(application.db.prepare('SELECT password_hash FROM users WHERE email = ?').get('citizen@example.test').password_hash, 'Citizen-Test9!');
    const wrongCode = String((Number(registration.body.localCode) + 1) % 1000000).padStart(6, '0');
    const wrongEmailCode = await request('/api/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ email: 'citizen@example.test', password: 'Citizen-Test9!', code: wrongCode })
    });
    assert.equal(wrongEmailCode.response.status, 400);
    const verifiedCitizen = await request('/api/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ email: 'citizen@example.test', password: 'Citizen-Test9!', code: registration.body.localCode })
    });
    assert.equal(verifiedCitizen.response.status, 200);
    const citizenCookie = verifiedCitizen.response.headers.get('set-cookie').split(';')[0];
    assert.match(verifiedCitizen.response.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
    const badOrigin = await request('/api/complaints', {
      method: 'POST',
      headers: { Origin: 'https://untrusted.example' },
      body: JSON.stringify({ title: 'Blocked', category: 'Other', location: 'Here', description: 'Blocked request' })
    }, citizenCookie);
    assert.equal(badOrigin.response.status, 403);

    const invalidComplaint = await request('/api/complaints', {
      method: 'POST',
      body: JSON.stringify({ title: '  ', category: 'Other', location: 'Here', description: 'Report' })
    }, citizenCookie);
    assert.equal(invalidComplaint.response.status, 400);

    const created = await request('/api/complaints', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Pipe leak', category: 'Water leakage', location: 'Ward 2',
        description: 'Water is flowing onto the road.', contact: '  '
      })
    }, citizenCookie);
    assert.equal(created.response.status, 201);
    assert.equal(created.body.department, 'Water Supply Department');
    assert.equal(created.body.contact, '');
    const complaintId = created.body.id;
    const agedSubmission = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    application.db.prepare('UPDATE complaints SET created_at = ?, updated_at = ? WHERE id = ?')
      .run(agedSubmission, agedSubmission, complaintId);

    const ownComplaint = await request(`/api/complaints/${complaintId}`, {}, citizenCookie);
    assert.equal(ownComplaint.response.status, 200);
    assert.equal(ownComplaint.body.history.length, 2);
    assert.equal(ownComplaint.body.overdue, true);

    const secondRegistration = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Other Citizen', email: 'other@example.test', password: 'Other-Citizen9!'
      })
    });
    const verifiedOther = await request('/api/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ email: 'other@example.test', password: 'Other-Citizen9!', code: secondRegistration.body.localCode })
    });
    const otherCitizenCookie = verifiedOther.response.headers.get('set-cookie').split(';')[0];
    assert.equal((await request(`/api/complaints/${complaintId}`, {}, otherCitizenCookie)).response.status, 404);

    const phoneRequest = await request('/api/account/contact/request', {
      method: 'POST',
      body: JSON.stringify({ type: 'phone', value: '+15551230001', currentPassword: 'Citizen-Test9!' })
    }, citizenCookie);
    assert.equal(phoneRequest.response.status, 200);
    const phoneVerified = await request('/api/account/contact/verify', {
      method: 'POST',
      body: JSON.stringify({ type: 'phone', value: '+15551230001', code: phoneRequest.body.localCode })
    }, citizenCookie);
    assert.equal(phoneVerified.response.status, 200);

    const backupEmailRequest = await request('/api/account/contact/request', {
      method: 'POST',
      body: JSON.stringify({ type: 'backup_email', value: 'backup@example.test', currentPassword: 'Citizen-Test9!' })
    }, citizenCookie);
    assert.equal(backupEmailRequest.response.status, 200);
    const backupEmailVerified = await request('/api/account/contact/verify', {
      method: 'POST',
      body: JSON.stringify({ type: 'backup_email', value: 'backup@example.test', code: backupEmailRequest.body.localCode })
    }, citizenCookie);
    assert.equal(backupEmailVerified.response.status, 200);

    const backupPhoneRequest = await request('/api/account/contact/request', {
      method: 'POST',
      body: JSON.stringify({ type: 'backup_phone', value: '+15551230002', currentPassword: 'Citizen-Test9!' })
    }, citizenCookie);
    assert.equal(backupPhoneRequest.response.status, 200);
    const backupPhoneVerified = await request('/api/account/contact/verify', {
      method: 'POST',
      body: JSON.stringify({ type: 'backup_phone', value: '+15551230002', code: backupPhoneRequest.body.localCode })
    }, citizenCookie);
    assert.equal(backupPhoneVerified.response.status, 200);

    const savedPreferences = await request('/api/account/preferences', {
      method: 'PUT',
      body: JSON.stringify({
        emailVisibleToStaff: true,
        phoneVisibleToStaff: true,
        notifyEmail: true,
        notifySms: true
      })
    }, citizenCookie);
    assert.equal(savedPreferences.response.status, 200);

    const citizenPrivilegeEscalation = await request(`/api/complaints/${complaintId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'Resolved', note: 'Attempt to change staff status' })
    }, citizenCookie);
    assert.equal(citizenPrivilegeEscalation.response.status, 403);
    const citizenEscalation = await request(`/api/complaints/${complaintId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'Escalated', note: 'The issue is still affecting residents.' })
    }, citizenCookie);
    assert.equal(citizenEscalation.response.status, 200);
    assert.equal(citizenEscalation.body.status, 'Escalated');

    const waterStaff = await login('staff-water@example.test');
    const roadStaff = await login('staff-road@example.test');
    const admin = await login('admin@example.test');
    assert.equal((await request(`/api/complaints/${complaintId}`, {}, roadStaff.cookie)).response.status, 404);
    assert.equal((await request('/api/complaints', {}, roadStaff.cookie)).body.length, 0);

    const staffList = await request('/api/staff', {}, waterStaff.cookie);
    assert.equal(staffList.response.status, 200);
    assert.equal(staffList.body.length, 1);
    const staffNotifications = await request('/api/notifications', {}, waterStaff.cookie);
    assert.equal(staffNotifications.body.length, 2);
    const assigned = await request(`/api/complaints/${complaintId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        status: 'In Progress',
        assignedUserId: staffList.body[0].id,
        note: 'Inspection scheduled.'
      })
    }, waterStaff.cookie);
    assert.equal(assigned.response.status, 200);
    assert.equal(assigned.body.assigned, 'staff-water');
    assert.equal(Object.hasOwn(assigned.body, 'contact'), false);
    assert.deepEqual(assigned.body.ownerContact, { email: 'citizen@example.test', phone: '+15551230001' });
    assert.equal(assigned.body.history.length, 5);
    assert.equal(assigned.body.overdue, false);
    assert.ok(assigned.body.firstResponseAt);

    const wrongDepartmentAssignment = await request(`/api/complaints/${complaintId}`, {
      method: 'PATCH',
      body: JSON.stringify({ assignedUserId: roadStaff.body.user.id, note: 'Wrong queue' })
    }, waterStaff.cookie);
    assert.equal(wrongDepartmentAssignment.response.status, 400);

    const evidenceBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const invalidEvidence = await request(`/api/complaints/${complaintId}/evidence`, {
      method: 'POST', headers: { 'Content-Type': 'image/png' }, body: Buffer.from('<script>')
    }, citizenCookie);
    assert.equal(invalidEvidence.response.status, 415);
    const overlongEvidenceDescription = await request(`/api/complaints/${complaintId}/evidence`, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/png',
        'X-File-Description': encodeURIComponent('x'.repeat(241))
      },
      body: evidenceBytes
    }, citizenCookie);
    assert.equal(overlongEvidenceDescription.response.status, 400);
    assert.match(overlongEvidenceDescription.body.error, /240 characters or fewer/);
    const evidence = await request(`/api/complaints/${complaintId}/evidence`, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/png',
        'X-File-Name': encodeURIComponent('proof.png'),
        'X-File-Description': encodeURIComponent('Shows the damaged water pipe.')
      },
      body: evidenceBytes
    }, citizenCookie);
    assert.equal(evidence.response.status, 201);
    assert.equal(evidence.body.description, 'Shows the damaged water pipe.');
    const secondEvidence = await request(`/api/complaints/${complaintId}/evidence`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: evidenceBytes
    }, citizenCookie);
    assert.equal(secondEvidence.response.status, 400);
    assert.equal(secondEvidence.body.error, 'A complaint can have at most 1 evidence file.');
    const complaintWithEvidence = await request(`/api/complaints/${complaintId}`, {}, citizenCookie);
    assert.equal(
      complaintWithEvidence.body.evidence.find((item) => item.id === evidence.body.id).description,
      'Shows the damaged water pipe.'
    );
    const privateEvidence = await request(evidence.body.url, {}, otherCitizenCookie);
    assert.equal(privateEvidence.response.status, 404);
    const ownEvidence = await request(evidence.body.url, {}, citizenCookie);
    assert.equal(ownEvidence.response.status, 200);
    assert.equal(ownEvidence.response.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await ownEvidence.response.arrayBuffer()), evidenceBytes);

    const secondComplaint = await request('/api/complaints', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Blocked evidence upload', category: 'Other', location: 'Ward 3',
        description: 'This report checks the total evidence storage limit.'
      })
    }, citizenCookie);
    assert.equal(secondComplaint.response.status, 201);
    const overStorageLimit = await request(`/api/complaints/${secondComplaint.body.id}/evidence`, {
      method: 'POST', headers: { 'Content-Type': 'image/png' }, body: evidenceBytes
    }, citizenCookie);
    assert.equal(overStorageLimit.response.status, 507);
    application.db.prepare('DELETE FROM complaints WHERE id = ?').run(secondComplaint.body.id);
    const oversizedEvidence = await request(`/api/complaints/${complaintId}/evidence`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: Buffer.concat([evidenceBytes, Buffer.alloc(5 * 1024 * 1024)])
    }, citizenCookie);
    assert.equal(oversizedEvidence.response.status, 413);

    const citizenNotifications = await request('/api/notifications', {}, citizenCookie);
    assert.equal(citizenNotifications.body.length, 3);
    assert.match(citizenNotifications.body[0].message, /In Progress/);

    const resolved = await request(`/api/complaints/${complaintId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'Resolved', note: 'Repair completed.' })
    }, admin.cookie);
    assert.equal(resolved.response.status, 200);
    const analytics = await request('/api/reports', {}, admin.cookie);
    assert.equal(analytics.response.status, 200);
    assert.equal(analytics.body.total, 2);
    assert.equal(analytics.body.byCategory['Water leakage'], 1);
    assert.equal(analytics.body.byStatus.Resolved, 1);
    assert.notEqual(analytics.body.averageResolutionHours, null);
    const dateFilteredReport = await request('/api/reports?from=2025-01-01', {}, admin.cookie);
    assert.equal(dateFilteredReport.body.total, 1);
    const invalidDateReport = await request('/api/reports?from=2026-02-31', {}, admin.cookie);
    assert.equal(invalidDateReport.response.status, 400);

    const legacy = await request('/api/complaints/CMP-LEGACY', {}, admin.cookie);
    assert.equal(legacy.response.status, 200);
    assert.equal(legacy.body.history[0].note, 'History preserved');
    assert.equal((await request('/api/complaints/CMP-LEGACY', {}, citizenCookie)).response.status, 404);

    const resetRequested = await request('/api/auth/reset/request', {
      method: 'POST',
      body: JSON.stringify({ contact: 'backup@example.test' })
    });
    assert.equal(resetRequested.response.status, 200);
    const resetVerified = await request('/api/auth/reset/verify', {
      method: 'POST',
      body: JSON.stringify({ contact: 'backup@example.test', code: resetRequested.body.localCode })
    });
    assert.equal(resetVerified.response.status, 200);
    const resetCompleted = await request('/api/auth/reset/complete', {
      method: 'POST',
      body: JSON.stringify({ resetToken: resetVerified.body.resetToken, password: 'Reset-Pass9!' })
    });
    assert.equal(resetCompleted.response.status, 200);
    assert.equal((await request('/api/complaints', {}, citizenCookie)).response.status, 401);

    const recoveredLogin = await login('citizen@example.test', 'Reset-Pass9!');
    const secondSession = await login('citizen@example.test', 'Reset-Pass9!');
    const activeSessions = await request('/api/sessions', {}, recoveredLogin.cookie);
    assert.equal(activeSessions.body.length, 2);
    assert.equal(activeSessions.body.filter((session) => session.current).length, 1);
    const revoked = await request('/api/sessions/revoke-others', { method: 'POST', body: '{}' }, recoveredLogin.cookie);
    assert.equal(revoked.body.revoked, 1);
    assert.equal((await request('/api/sessions', {}, recoveredLogin.cookie)).body.length, 1);
    assert.equal((await request('/api/complaints', {}, secondSession.cookie)).response.status, 401);

    await new Promise((resolve) => setTimeout(resolve, 50));
    const complaintEmail = outboundMessages.find((message) => message.channel === 'email' && message.to === 'citizen@example.test');
    assert.ok(complaintEmail);
    assert.match(complaintEmail.text, /Manage or unsubscribe:/);
    assert.match(complaintEmail.headers['List-Unsubscribe'], /portal\.example\.test/);
    const unsubscribeToken = /[?&]token=([A-Za-z0-9_-]+)/.exec(complaintEmail.text)[1];
    const unsubscribeResponse = await fetch(`${baseUrl}/api/notifications/unsubscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `token=${encodeURIComponent(unsubscribeToken)}`
    });
    assert.equal(unsubscribeResponse.status, 200);
    const preferencesAfterUnsubscribe = await request('/api/account', {}, recoveredLogin.cookie);
    assert.equal(preferencesAfterUnsubscribe.body.account.notifyEmail, false);
    assert.equal(preferencesAfterUnsubscribe.body.account.notifySms, false);
    assert.ok(outboundMessages.some((message) => message.subject === 'ResolveTrack sign-in alert'));
    assert.ok(outboundMessages.some((message) => message.subject === 'ResolveTrack password changed'));
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    application.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

