'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const Database = require('better-sqlite3');
const { createMessagingService } = require('./messaging');
const { createMemoryRateLimitStore, createUpstashRateLimitStore } = require('./rate-limit');

const CATEGORIES = [
  'Garbage collection',
  'Road damage',
  'Streetlight',
  'Water leakage',
  'Noise',
  'Bad smell',
  'Other'
];
const DEPARTMENTS = {
  'Garbage collection': 'Municipal Corporation',
  'Road damage': 'Municipal / Public Works',
  Streetlight: 'Electricity / Local Authority',
  'Water leakage': 'Water Supply Department',
  Noise: 'Local Administration',
  'Bad smell': 'Municipal Corporation',
  Other: 'Local Administration'
};
const STATUSES = ['Submitted', 'Under Review', 'In Progress', 'Resolved', 'Escalated', 'Reopened'];
const OPEN_STATUSES = STATUSES.filter((status) => status !== 'Resolved');
const MAX_EVIDENCE_BYTES = 5 * 1024 * 1024;
const MAX_EVIDENCE_PER_COMPLAINT = 1;
const MAX_EVIDENCE_DESCRIPTION_LENGTH = 240;
const DEFAULT_MAX_EVIDENCE_STORAGE_BYTES = 512 * 1024 * 1024;
const DEFAULT_MIN_FREE_DISK_BYTES = 50 * 1024 * 1024;
const MAX_CONFIGURED_STORAGE_BYTES = 100 * 1024 * 1024 * 1024;
const SESSION_COOKIE = 'resolvetrack_session';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIME_EXTENSIONS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/webm': '.webm'
};

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `${salt}:${hash.toString('hex')}`;
}

function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string' || !storedHash.includes(':')) return false;
  const [salt, encoded] = storedHash.split(':');
  const expected = Buffer.from(encoded, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function passwordRequirements(password) {
  if (typeof password !== 'string') return ['Use a password of at least 8 characters.'];
  const requirements = [];
  if (password.length < 8) requirements.push('At least 8 characters');
  if (!/[A-Z]/.test(password)) requirements.push('One uppercase letter');
  if (!/[a-z]/.test(password)) requirements.push('One lowercase letter');
  if (!/[0-9]/.test(password)) requirements.push('One number');
  if (!/[^A-Za-z0-9]/.test(password)) requirements.push('One special character');
  if (password.length > 200) requirements.push('No more than 200 characters');
  return requirements;
}

function normalizePhone(value) {
  if (typeof value !== 'string' || value.length > 32) return null;
  const phone = value.replace(/[\s().-]/g, '');
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null;
}

function normalizeText(value, maxLength) {
  if (typeof value !== 'string') return null;
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized && normalized.length <= maxLength ? normalized : null;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function positiveConfig(value, fallback, name, maximum) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`${name} must be an integer between 1 and ${maximum}.`);
  }
  return parsed;
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index >= 0 && part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim());
      } catch {
        return '';
      }
    }
  }
  return '';
}

function migrateDatabase(db, evidenceDir) {
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  db.pragma('secure_delete = ON');
  db.pragma('journal_size_limit = 67108864');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('citizen', 'staff', 'admin')),
      department TEXT,
      created_at TEXT NOT NULL,
      CHECK ((role = 'staff' AND department IS NOT NULL) OR (role != 'staff' AND department IS NULL))
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      session_id TEXT,
      user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS complaints (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      department TEXT NOT NULL,
      location TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Submitted',
      assigned TEXT NOT NULL DEFAULT 'Unassigned',
      contact TEXT,
      evidence TEXT NOT NULL DEFAULT '[]',
      history TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS action_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      complaint_id TEXT NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
      actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      actor_name TEXT NOT NULL,
      title TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS action_history_complaint_idx ON action_history(complaint_id, id);
    CREATE TABLE IF NOT EXISTS evidence (
      id TEXT PRIMARY KEY,
      complaint_id TEXT NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      storage_name TEXT NOT NULL,
      description TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS evidence_complaint_idx ON evidence(complaint_id);
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      complaint_id TEXT REFERENCES complaints(id) ON DELETE CASCADE,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL,
      read_at TEXT
    );
    CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications(user_id, created_at);
    CREATE TABLE IF NOT EXISTS auth_codes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL,
      channel TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
      destination TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      consumed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS auth_codes_lookup_idx ON auth_codes(user_id, purpose, channel, created_at);
    CREATE TABLE IF NOT EXISTS password_reset_grants (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      used_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS failed_logins (
      subject_hash TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS security_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      actor TEXT NOT NULL,
      event_type TEXT NOT NULL,
      description TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
  `);

  const evidenceColumns = new Set(db.prepare('PRAGMA table_info(evidence)').all().map((column) => column.name));
  if (!evidenceColumns.has('description')) db.exec('ALTER TABLE evidence ADD COLUMN description TEXT');

  const columns = new Set(db.prepare('PRAGMA table_info(complaints)').all().map((column) => column.name));
  const additions = {
    owner_id: 'TEXT REFERENCES users(id) ON DELETE SET NULL',
    assigned_user_id: 'TEXT REFERENCES users(id) ON DELETE SET NULL',
    resolved_at: 'TEXT',
    first_response_at: 'TEXT'
  };
  for (const [name, definition] of Object.entries(additions)) {
    if (!columns.has(name)) db.exec(`ALTER TABLE complaints ADD COLUMN ${name} ${definition}`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS complaints_owner_idx ON complaints(owner_id, updated_at)');
  db.exec('CREATE INDEX IF NOT EXISTS complaints_department_idx ON complaints(department, updated_at)');

  const userColumns = new Set(db.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
  const userAdditions = {
    email_verified_at: 'TEXT',
    phone: 'TEXT',
    phone_verified_at: 'TEXT',
    backup_email: 'TEXT',
    backup_email_verified_at: 'TEXT',
    backup_phone: 'TEXT',
    backup_phone_verified_at: 'TEXT',
    email_visible_to_staff: 'INTEGER NOT NULL DEFAULT 0',
    phone_visible_to_staff: 'INTEGER NOT NULL DEFAULT 0',
    notify_email: 'INTEGER NOT NULL DEFAULT 1',
    notify_sms: 'INTEGER NOT NULL DEFAULT 0',
    unsubscribe_token_hash: 'TEXT'
  };
  for (const [name, definition] of Object.entries(userAdditions)) {
    if (!userColumns.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${definition}`);
  }
  const sessionColumns = new Set(db.prepare('PRAGMA table_info(sessions)').all().map((column) => column.name));
  if (!sessionColumns.has('session_id')) db.exec('ALTER TABLE sessions ADD COLUMN session_id TEXT');
  if (!sessionColumns.has('user_agent')) db.exec('ALTER TABLE sessions ADD COLUMN user_agent TEXT');
  db.prepare('UPDATE sessions SET session_id = lower(hex(randomblob(16))) WHERE session_id IS NULL').run();
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS sessions_id_idx ON sessions(session_id)');
  const migration = 'legacy-json-history-and-evidence-v1';
  const applied = db.prepare('SELECT 1 FROM app_migrations WHERE name = ?').get(migration);
  if (!applied) {
    const legacyRows = db.prepare('SELECT id, evidence, history, status, updated_at FROM complaints').all();
    let skippedEvidence = 0;
    const addHistory = db.prepare(`
      INSERT INTO action_history (complaint_id, actor_name, title, note, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    const addEvidence = db.prepare(`
      INSERT INTO evidence (id, complaint_id, original_name, mime_type, size_bytes, storage_name, description, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateLegacy = db.prepare(`
      UPDATE complaints
      SET evidence = ?, history = ?,
          first_response_at = CASE WHEN status = 'Submitted' THEN first_response_at ELSE COALESCE(first_response_at, updated_at) END
      WHERE id = ?
    `);
    const migratedAt = new Date().toISOString();
    const transaction = db.transaction(() => {
      for (const row of legacyRows) {
        let history = [];
        let evidence = [];
        try {
          history = JSON.parse(row.history || '[]');
        } catch {
          history = [];
        }
        try {
          evidence = JSON.parse(row.evidence || '[]');
        } catch {
          evidence = [];
        }
        for (const entry of Array.isArray(history) ? history : []) {
          if (!entry || typeof entry !== 'object') continue;
          addHistory.run(
            row.id,
            normalizeText(entry.by, 100) || 'Legacy record',
            normalizeText(entry.title, 160) || 'Previous update',
            normalizeText(entry.note, 1000) || 'Imported from the previous application.',
            typeof entry.at === 'string' && !Number.isNaN(Date.parse(entry.at)) ? entry.at : migratedAt
          );
        }
        for (const item of Array.isArray(evidence) ? evidence : []) {
          if (!item || typeof item !== 'object' || typeof item.data !== 'string') {
            skippedEvidence += 1;
            continue;
          }
          const match = /^data:(image\/(?:jpeg|png|gif|webp)|video\/(?:mp4|webm));base64,([A-Za-z0-9+/=]+)$/.exec(item.data);
          if (!match) {
            skippedEvidence += 1;
            continue;
          }
          const bytes = Buffer.from(match[2], 'base64');
          const mime = match[1];
          if (bytes.length > MAX_EVIDENCE_BYTES || !validEvidenceSignature(bytes, mime)) {
            skippedEvidence += 1;
            continue;
          }
          const id = crypto.randomUUID();
          const storageName = `${id}${MIME_EXTENSIONS[mime]}`;
          fs.writeFileSync(path.join(evidenceDir, storageName), bytes, { flag: 'wx', mode: 0o600 });
          addEvidence.run(
            id,
            row.id,
            normalizeText(item.name, 160) || `legacy-evidence${MIME_EXTENSIONS[mime]}`,
            mime,
            bytes.length,
            storageName,
            normalizeText(item.description, MAX_EVIDENCE_DESCRIPTION_LENGTH),
            migratedAt
          );
        }
        updateLegacy.run('[]', '[]', row.id);
      }
      db.prepare('INSERT INTO app_migrations (name, applied_at) VALUES (?, ?)').run(migration, migratedAt);
    });
    transaction();
    if (skippedEvidence) {
      console.warn(`ResolveTrack migration skipped ${skippedEvidence} legacy evidence attachment(s) that did not meet the supported size and file-type checks.`);
    }
  }
}

function validEvidenceSignature(bytes, mime) {
  if (mime === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === 'image/gif') return bytes.subarray(0, 3).toString() === 'GIF';
  if (mime === 'image/webp') return bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
  if (mime === 'video/mp4') return bytes.length >= 12 && bytes.subarray(4, 8).toString() === 'ftyp';
  if (mime === 'video/webm') return bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  return false;
}

function isWithinDirectory(directory, target) {
  const relative = path.relative(directory, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function createApplication(options = {}) {
  const environment = options.env || process.env;
  const dbPath = options.dbPath || process.env.DATABASE_PATH || path.join(__dirname, 'resolvetrack.db');
  const evidenceDir = options.evidenceDir || process.env.EVIDENCE_DIR || path.join(__dirname, 'private-evidence');
  const sessionHours = positiveConfig(options.sessionHours ?? process.env.SESSION_HOURS, 12, 'SESSION_HOURS', 720);
  const responseTargetHours = positiveConfig(options.responseTargetHours ?? process.env.RESPONSE_TARGET_HOURS, 72, 'RESPONSE_TARGET_HOURS', 8760);
  const maxEvidenceStorageBytes = positiveConfig(
    options.maxEvidenceStorageBytes ?? environment.MAX_EVIDENCE_STORAGE_BYTES,
    DEFAULT_MAX_EVIDENCE_STORAGE_BYTES,
    'MAX_EVIDENCE_STORAGE_BYTES',
    MAX_CONFIGURED_STORAGE_BYTES
  );
  const minFreeDiskBytes = positiveConfig(
    options.minFreeDiskBytes ?? environment.MIN_FREE_DISK_BYTES,
    DEFAULT_MIN_FREE_DISK_BYTES,
    'MIN_FREE_DISK_BYTES',
    MAX_CONFIGURED_STORAGE_BYTES
  );
  const rateLimitUrl = environment.UPSTASH_REDIS_REST_URL;
  const rateLimitToken = environment.UPSTASH_REDIS_REST_TOKEN;
  if (Boolean(rateLimitUrl) !== Boolean(rateLimitToken)) {
    throw new Error('Configure both UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN, or leave both unset.');
  }
  const rateLimitStore = options.rateLimitStore || (rateLimitUrl && rateLimitToken
    ? createUpstashRateLimitStore(rateLimitUrl, rateLimitToken, options.rateLimitFetch)
    : createMemoryRateLimitStore());
  if (environment.NODE_ENV === 'production' && !rateLimitUrl) {
    console.warn('Shared rate limiting is not configured; limits apply per server process. Configure Upstash Redis for multiple instances.');
  }
  const cookieSecure = options.cookieSecure !== undefined
    ? options.cookieSecure
    : environment.COOKIE_SECURE === 'true' || environment.NODE_ENV === 'production';
  fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  fs.mkdirSync(evidenceDir, { recursive: true, mode: 0o700 });
  const publicDir = fs.realpathSync(path.join(__dirname, 'squid4'));
  const resolvedEvidenceDir = fs.realpathSync(evidenceDir);
  const resolvedDbPath = fs.existsSync(dbPath)
    ? fs.realpathSync(dbPath)
    : path.join(fs.realpathSync(path.dirname(path.resolve(dbPath))), path.basename(dbPath));
  if (isWithinDirectory(publicDir, resolvedEvidenceDir) || isWithinDirectory(publicDir, resolvedDbPath)) {
    throw new Error('DATABASE_PATH and EVIDENCE_DIR must be outside the publicly served website directory.');
  }
  const db = new Database(resolvedDbPath);
  migrateDatabase(db, resolvedEvidenceDir);
  const app = express();
  let isClosed = false;
  const authCodeSecret = options.authCodeSecret || environment.AUTH_CODE_SECRET || crypto.randomBytes(32).toString('hex');
  if (environment.NODE_ENV === 'production' && (!environment.AUTH_CODE_SECRET || environment.AUTH_CODE_SECRET.length < 32)) {
    db.close();
    throw new Error('Production requires AUTH_CODE_SECRET to be configured with at least 32 characters.');
  }
  const messaging = options.messaging || createMessagingService(environment);
  const aiFetch = options.aiFetch || global.fetch;
  const useGemini = Boolean(environment.GEMINI_API_KEY) || !environment.OPENAI_API_KEY;
  const aiApiKey = environment.GEMINI_API_KEY || environment.OPENAI_API_KEY;
  const aiApiUrl = environment.AI_API_URL || (useGemini
    ? 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
    : 'https://api.openai.com/v1/chat/completions');
  const aiModel = environment.AI_MODEL || (useGemini ? 'gemini-3.6-flash' : 'gpt-4o-mini');
  const DUMMY_PASSWORD_HASH = hashPassword(crypto.randomBytes(32).toString('hex'));
  const sessionDurationMs = sessionHours * 60 * 60 * 1000;
  db.prepare('DELETE FROM auth_codes WHERE created_at < ?').run(Date.now() - 7 * 24 * 60 * 60 * 1000);
  db.prepare('DELETE FROM password_reset_grants WHERE created_at < ?').run(Date.now() - 7 * 24 * 60 * 60 * 1000);
  db.prepare('DELETE FROM failed_logins WHERE updated_at < ?').run(Date.now() - 7 * 24 * 60 * 60 * 1000);

  if (environment.TRUST_PROXY === 'true') app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': [
        "default-src 'self'",
        "base-uri 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
        "img-src 'self' data: blob:",
        "media-src 'self' blob:",
        "font-src 'self' data:",
        "style-src 'self' 'unsafe-inline'",
        "script-src 'self'",
        "connect-src 'self'"
      ].join('; '),
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), geolocation=(), microphone=()',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'X-Permitted-Cross-Domain-Policies': 'none'
    });
    if (environment.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }
    next();
  });
  app.use(express.json({ limit: '100kb', strict: true }));
  app.use('/api', (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store' });
    next();
  });

  async function limitAuthRequests(req, res, next) {
    try {
      const result = await rateLimitStore.take('auth', req.ip || 'unknown', 20, 15 * 60 * 1000);
      if (!result.allowed) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))));
        return res.status(429).json({ error: 'Too many authentication requests. Try again in 15 minutes.' });
      }
      next();
    } catch {
      console.error('Authentication rate limiting is unavailable; request rejected.');
      res.status(503).json({ error: 'Authentication is temporarily unavailable. Please try again shortly.' });
    }
  }

  function isLoopbackRequest(req) {
    const ip = req.ip || '';
    return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip)
      && ['localhost', '127.0.0.1', '[::1]'].includes((req.hostname || '').toLowerCase());
  }

  function otpDigest(userId, purpose, channel, destination, code) {
    return crypto.createHmac('sha256', authCodeSecret)
      .update(`${userId}\n${purpose}\n${channel}\n${destination}\n${code}`)
      .digest('hex');
  }

  function failedLoginKey(email) {
    return crypto.createHmac('sha256', authCodeSecret).update(`login:${email}`).digest('hex');
  }

  function unlockLogin(email) {
    db.prepare('DELETE FROM failed_logins WHERE subject_hash = ?').run(failedLoginKey(email.trim().toLowerCase()));
  }

  function equalHex(left, right) {
    if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
    return crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
  }

  async function issueCode(req, { userId, purpose, channel, destination, name }) {
    const now = Date.now();
    const previous = db.prepare(`
      SELECT created_at FROM auth_codes
      WHERE user_id = ? AND purpose = ? AND channel = ?
      ORDER BY created_at DESC LIMIT 1
    `).get(userId, purpose, channel);
    if (previous && now - previous.created_at < 60000) {
      const error = new Error('Wait one minute before requesting another code.');
      error.status = 429;
      throw error;
    }
    const recent = db.prepare(`
      SELECT COUNT(*) AS count FROM auth_codes
      WHERE user_id = ? AND purpose = ? AND channel = ? AND created_at >= ?
    `).get(userId, purpose, channel, now - 60 * 60 * 1000).count;
    if (recent >= 5) {
      const error = new Error('Too many codes requested. Try again in an hour.');
      error.status = 429;
      throw error;
    }
    const localDelivery = messaging.localTestMode && isLoopbackRequest(req);
    if (messaging.localTestMode && !localDelivery) {
      const error = new Error('Local code testing is available only from localhost.');
      error.status = 403;
      throw error;
    }
    const code = String(crypto.randomInt(100000, 1000000));
    const purposeText = {
      verify_email: 'verify your ResolveTrack account',
      verify_phone: 'verify your ResolveTrack phone number',
      backup_email: 'verify your backup email',
      backup_phone: 'verify your backup phone number',
      password_reset: 'reset your ResolveTrack password',
      admin_login: 'complete administrator sign-in',
      email_change: 'verify your new ResolveTrack email',
      phone_change: 'verify your new phone number'
    }[purpose] || 'verify your ResolveTrack account';
    const message = `Your code to ${purposeText} is ${code}. It expires in 10 minutes. If you did not request this, ignore this message.`;
    if (!localDelivery) {
      if (channel === 'email') await messaging.sendEmail(destination, 'Your ResolveTrack verification code', message);
      else await messaging.sendSms(destination, message);
    }
    const id = crypto.randomUUID();
    const transaction = db.transaction(() => {
      db.prepare(`
        UPDATE auth_codes SET consumed_at = ?
        WHERE user_id = ? AND purpose = ? AND channel = ? AND consumed_at IS NULL
      `).run(now, userId, purpose, channel);
      db.prepare(`
        INSERT INTO auth_codes
          (id, user_id, purpose, channel, destination, code_hash, expires_at, attempts, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
      `).run(id, userId, purpose, channel, destination, otpDigest(userId, purpose, channel, destination, code), now + 10 * 60 * 1000, now);
    });
    transaction();
    return localDelivery ? code : null;
  }

  function consumeCode({ userId, purpose, channel, destination, code }) {
    const now = Date.now();
    const row = db.prepare(`
      SELECT * FROM auth_codes
      WHERE user_id = ? AND purpose = ? AND channel = ? AND destination = ? AND consumed_at IS NULL
      ORDER BY created_at DESC LIMIT 1
    `).get(userId, purpose, channel, destination);
    if (!row || row.expires_at <= now || row.attempts >= 5) return false;
    const matched = typeof code === 'string' && /^\d{6}$/.test(code)
      && equalHex(row.code_hash, otpDigest(userId, purpose, channel, destination, code));
    const transaction = db.transaction(() => {
      if (matched) {
        db.prepare('UPDATE auth_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL').run(now, row.id);
      } else {
        const attempts = row.attempts + 1;
        db.prepare('UPDATE auth_codes SET attempts = ?, consumed_at = ? WHERE id = ?')
          .run(attempts, attempts >= 5 ? now : null, row.id);
      }
    });
    transaction();
    return matched;
  }

  function addSecurityEvent(userId, eventType, description, actor = 'user') {
    db.prepare(`
      INSERT INTO security_events (user_id, actor, event_type, description, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(userId, actor, eventType, normalizeText(description, 240) || eventType, new Date().toISOString());
  }

  function unsubscribeToken(userId) {
    const token = crypto.createHmac('sha256', authCodeSecret).update(`unsubscribe:${userId}`).digest('base64url');
    db.prepare('UPDATE users SET unsubscribe_token_hash = ? WHERE id = ?')
      .run(crypto.createHash('sha256').update(token).digest('hex'), userId);
    return token;
  }

  function notifyUser(userId, complaintId, message) {
    if (!userId) return;
    const safeMessage = normalizeText(message, 500);
    if (!safeMessage) return;
    db.prepare(`
      INSERT INTO notifications (id, user_id, complaint_id, message, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(crypto.randomUUID(), userId, complaintId, safeMessage, new Date().toISOString());
    setImmediate(async () => {
      try {
        if (isClosed) return;
        const user = db.prepare(`
          SELECT email, email_verified_at, phone, phone_verified_at, notify_email, notify_sms
          FROM users WHERE id = ?
        `).get(userId);
        if (!user) return;
        const failures = [];
        const token = unsubscribeToken(userId);
        const baseUrl = (environment.APP_BASE_URL || '').replace(/\/+$/, '');
        const unsubscribe = baseUrl ? `\nManage or unsubscribe: ${baseUrl}/api/notifications/unsubscribe?token=${encodeURIComponent(token)}` : '';
        if (user.notify_email && user.email_verified_at) {
          try {
            const headers = baseUrl ? {
              'List-Unsubscribe': `<${baseUrl}/api/notifications/unsubscribe?token=${encodeURIComponent(token)}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
            } : {};
            await messaging.sendEmail(
              user.email,
              `ResolveTrack complaint update${complaintId ? `: ${complaintId}` : ''}`,
              `${safeMessage}${unsubscribe}`,
              headers
            );
          } catch {
            failures.push('email');
          }
        }
        if (user.notify_sms && user.phone_verified_at && user.phone) {
          try {
            await messaging.sendSms(user.phone, `ResolveTrack: ${safeMessage}`);
          } catch {
            failures.push('SMS');
          }
        }
        if (failures.length && !isClosed) {
          console.warn(`Complaint notification delivery failed for account ${userId} (${failures.join(', ')}).`);
          db.prepare(`
            INSERT INTO notifications (id, user_id, complaint_id, message, created_at)
            VALUES (?, ?, ?, ?, ?)
          `).run(
            crypto.randomUUID(),
            userId,
            complaintId,
            `Your complaint update was saved, but optional ${failures.join(' and ')} delivery failed. Check your account notification settings.`,
            new Date().toISOString()
          );
        }
      } catch {
        if (!isClosed) console.warn(`Complaint notification processing failed for account ${userId}.`);
      }
    });
  }

  function sendSecurityAlert(userId, subject, message) {
    setImmediate(async () => {
      try {
        if (isClosed) return;
        const user = db.prepare(`
          SELECT email, email_verified_at, phone, phone_verified_at
          FROM users WHERE id = ?
        `).get(userId);
        if (!user) return;
        if (user.email_verified_at) {
          try {
            await messaging.sendEmail(user.email, subject, message);
          } catch {
            console.warn(`Security email delivery failed for account ${userId}.`);
          }
        }
        if (user.phone_verified_at && user.phone) {
          try {
            await messaging.sendSms(user.phone, `ResolveTrack security alert: ${message}`);
          } catch {
            console.warn(`Security SMS delivery failed for account ${userId}.`);
          }
        }
      } catch {
        if (!isClosed) console.warn(`Security alert processing failed for account ${userId}.`);
      }
    });
  }

  function setSessionCookie(res, token) {
    const attributes = [
      `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${Math.floor(sessionDurationMs / 1000)}`
    ];
    if (cookieSecure) attributes.push('Secure');
    res.setHeader('Set-Cookie', attributes.join('; '));
  }

  function clearSessionCookie(res) {
    const attributes = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
    if (cookieSecure) attributes.push('Secure');
    res.setHeader('Set-Cookie', attributes.join('; '));
  }

  const createSession = db.transaction((userId, userAgent = '') => {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const sessionId = crypto.randomUUID();
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at, session_id, user_agent) VALUES (?, ?, ?, ?, ?, ?)')
      .run(crypto.createHash('sha256').update(token).digest('hex'), userId, now + sessionDurationMs, new Date(now).toISOString(), sessionId, String(userAgent).slice(0, 300));
    return { token, sessionId };
  });

  function requireAuth(req, res, next) {
    const token = readCookie(req, SESSION_COOKIE);
    if (!token || token.length > 200) return res.status(401).json({ error: 'Sign in to continue.' });
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const session = db.prepare(`
      SELECT users.id, users.email, users.name, users.role, users.department, sessions.session_id
      FROM sessions JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = ? AND sessions.expires_at > ?
    `).get(tokenHash, Date.now());
    if (!session) return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
    req.user = session;
    req.sessionId = session.session_id;
    req.sessionTokenHash = tokenHash;
    next();
  }

  function checkSameOrigin(req, res, next) {
    const origin = req.get('origin');
    if (!origin) return next();
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      return res.status(403).json({ error: 'Request origin is not allowed.' });
    }
    const expectedProtocol = req.secure ? 'https:' : 'http:';
    if (parsed.host !== req.get('host') || parsed.protocol !== expectedProtocol) {
      return res.status(403).json({ error: 'Request origin is not allowed.' });
    }
    next();
  }

  function complaintAccess(row, user) {
    return user.role === 'admin'
      || (user.role === 'citizen' && row.owner_id === user.id)
      || (user.role === 'staff' && row.owner_id !== null && row.department === user.department);
  }

  function getComplaintRow(id) {
    return db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
  }

  function publicEvidence(complaintId) {
    return db.prepare(`
      SELECT id, original_name AS name, mime_type AS type, size_bytes AS size,
        description, created_at AS createdAt
      FROM evidence WHERE complaint_id = ? ORDER BY created_at, id
    `).all(complaintId).map((entry) => ({ ...entry, url: `/api/evidence/${encodeURIComponent(entry.id)}` }));
  }

  function complaintResponse(row, user, includeDetails = false) {
    const response = {
      id: row.id,
      title: row.title,
      category: row.category,
      department: row.department,
      location: row.location,
      description: row.description,
      status: row.status,
      assigned: row.assigned || 'Unassigned',
      assignedUserId: row.assigned_user_id || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      resolvedAt: row.resolved_at || null,
      firstResponseAt: row.first_response_at || null,
      overdue: row.status !== 'Resolved' && !row.first_response_at
        && Date.now() - Date.parse(row.created_at) > responseTargetHours * 60 * 60 * 1000,
      evidence: publicEvidence(row.id)
    };
    if (row.owner_id === user.id || user.role === 'admin') response.contact = row.contact || '';
    if (user.role === 'staff' && row.owner_id) {
      const owner = db.prepare(`
        SELECT email, email_verified_at, phone, phone_verified_at,
          email_visible_to_staff, phone_visible_to_staff
        FROM users WHERE id = ?
      `).get(row.owner_id);
      if (owner) {
        response.ownerContact = {
          email: owner.email_visible_to_staff && owner.email_verified_at ? owner.email : null,
          phone: owner.phone_visible_to_staff && owner.phone_verified_at ? owner.phone : null
        };
      }
    }
    if (includeDetails) {
      response.history = db.prepare(`
        SELECT title, note, actor_name AS by, created_at AS at
        FROM action_history WHERE complaint_id = ? ORDER BY id
      `).all(row.id);
    }
    return response;
  }

  function notifyDepartmentStaff(department, complaintId, message, exceptUserId) {
    const staff = db.prepare('SELECT id FROM users WHERE role = ? AND department = ?').all('staff', department);
    for (const person of staff) {
      if (person.id !== exceptUserId) notifyUser(person.id, complaintId, message);
    }
  }

  app.get('/api/meta', async (req, res) => {
    const [emailReady, smsReady] = await Promise.all([messaging.emailAvailable(), messaging.smsAvailable()]);
    res.json({
      categories: CATEGORIES,
      departments: [...new Set(Object.values(DEPARTMENTS))],
      statuses: STATUSES,
      responseTargetHours,
      assistant: { available: Boolean(aiApiKey) },
      verification: {
        email: { available: emailReady, mode: messaging.localTestMode ? 'local-test' : 'provider' },
        sms: { available: smsReady, mode: 'provider' }
      }
    });
  });

  app.post('/api/auth/register', checkSameOrigin, limitAuthRequests, async (req, res) => {
    const name = normalizeText(req.body?.name, 100);
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const phone = req.body?.phone ? normalizePhone(req.body.phone) : null;
    const password = req.body?.password;
    const unmet = passwordRequirements(password);
    if (!name || !EMAIL_PATTERN.test(email) || email.length > 254 || (req.body?.phone && !phone)) {
      return res.status(400).json({ error: 'Enter your name, a valid email address, and an optional phone number in international format.' });
    }
    if (unmet.length) return res.status(400).json({ error: `Password requirements not met: ${unmet.join(', ')}.`, passwordRequirements: unmet });
    const id = crypto.randomUUID();
    try {
      db.prepare(`
        INSERT INTO users (id, email, name, password_hash, role, department, created_at, phone)
        VALUES (?, ?, ?, ?, 'citizen', NULL, ?, ?)
      `).run(id, email, name, hashPassword(password), new Date().toISOString(), phone);
    } catch (error) {
      if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'An account with this email already exists.' });
      throw error;
    }
    try {
      const localCode = await issueCode(req, { userId: id, purpose: 'verify_email', channel: 'email', destination: email });
      return res.status(201).json({
        message: 'Your account was created. Enter the verification code sent to your email to activate it.',
        localCode
      });
    } catch (error) {
      return res.status(error.status || 503).json({
        error: error.status ? error.message : 'Your account was saved, but email verification could not be sent. Check provider setup or try resending later.',
        accountCreated: true,
        email
      });
    }
  });

  app.post('/api/auth/resend-verification', checkSameOrigin, limitAuthRequests, async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!EMAIL_PATTERN.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
    const user = db.prepare('SELECT id FROM users WHERE email = ? AND email_verified_at IS NULL').get(email);
    let localCode = null;
    const deliveryAvailable = await messaging.emailAvailable();
    if (user) {
      try {
        localCode = await issueCode(req, { userId: user.id, purpose: 'verify_email', channel: 'email', destination: email });
      } catch {
        console.warn('Email verification resend unavailable or throttled.');
      }
    }
    res.json({
      message: 'If this address has an unverified account and delivery is available, a new code has been sent.',
      deliveryAvailable,
      localCode
    });
  });

  app.post('/api/auth/verify-email', checkSameOrigin, limitAuthRequests, async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const user = db.prepare('SELECT id, email, name, password_hash, role, department, email_verified_at FROM users WHERE email = ?').get(email);
    if (!user || user.email_verified_at || typeof req.body?.password !== 'string'
      || !verifyPassword(req.body.password, user.password_hash)) {
      return res.status(400).json({ error: 'The email or verification code is invalid or expired.' });
    }
    if (!consumeCode({ userId: user.id, purpose: 'verify_email', channel: 'email', destination: email, code: req.body?.code })) {
      return res.status(400).json({ error: 'The verification code is invalid or expired. Codes expire after 10 minutes and allow up to 5 attempts.' });
    }
    db.prepare('UPDATE users SET email_verified_at = ? WHERE id = ?').run(new Date().toISOString(), user.id);
    addSecurityEvent(user.id, 'email_verified', 'Primary email address verified.');
    if (user.role === 'admin') {
      try {
        const localCode = await issueCode(req, { userId: user.id, purpose: 'admin_login', channel: 'email', destination: email });
        return res.json({ requiresCode: true, localCode, message: 'Email verified. Enter the additional administrator verification code.' });
      } catch {
        return res.status(503).json({ error: 'Email verified, but administrator sign-in verification is unavailable. Try signing in again later.' });
      }
    }
    const session = createSession(user.id, req.get('user-agent'));
    setSessionCookie(res, session.token);
    res.json({
      user: { id: user.id, email: user.email, name: user.name, role: user.role, department: user.department },
      responseTargetHours
    });
  });

  app.post('/api/auth/login', checkSameOrigin, limitAuthRequests, async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = req.body?.password;
    if (!EMAIL_PATTERN.test(email) || typeof password !== 'string' || password.length > 200) {
      return res.status(400).json({ error: 'Enter your email and password.' });
    }
    const subjectHash = failedLoginKey(email);
    let failed = db.prepare('SELECT attempts, locked_until FROM failed_logins WHERE subject_hash = ?').get(subjectHash);
    if (failed?.locked_until > Date.now()) return res.status(429).json({ error: 'Sign-in is temporarily locked. Try again later or reset your password.' });
    if (failed) db.prepare('DELETE FROM failed_logins WHERE subject_hash = ?').run(subjectHash);
    const user = db.prepare('SELECT id, email, name, password_hash, role, department, email_verified_at FROM users WHERE email = ?').get(email);
    const valid = user
      ? verifyPassword(password, user.password_hash)
      : verifyPassword(password, DUMMY_PASSWORD_HASH);
    if (!user || !valid) {
      const currentAttempts = failed?.locked_until > 0 ? 0 : (failed?.attempts || 0);
      const attempts = currentAttempts + 1;
      const lockedUntil = attempts >= 5 ? Date.now() + 15 * 60 * 1000 : 0;
      db.prepare(`
        INSERT INTO failed_logins (subject_hash, attempts, locked_until, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(subject_hash) DO UPDATE SET attempts = excluded.attempts,
          locked_until = excluded.locked_until, updated_at = excluded.updated_at
      `).run(subjectHash, attempts, lockedUntil, Date.now());
      return res.status(attempts >= 5 ? 429 : 401).json({
        error: attempts >= 5 ? 'Sign-in is temporarily locked for 15 minutes. Reset your password if you need help.' : 'Email or password is incorrect.'
      });
    }
    db.prepare('DELETE FROM failed_logins WHERE subject_hash = ?').run(subjectHash);
    if (!user.email_verified_at && user.role !== 'admin') {
      try {
        const localCode = await issueCode(req, { userId: user.id, purpose: 'verify_email', channel: 'email', destination: user.email });
        return res.json({
          requiresEmailVerification: true,
          email: user.email,
          localCode,
          message: 'Enter the verification code sent to your email to activate your account.'
        });
      } catch (error) {
        return res.status(error.status || 503).json({
          error: error.status ? error.message : 'Email verification is unavailable. Check provider setup or try again later.'
        });
      }
    }
    if (user.role === 'admin') {
      try {
        const localCode = await issueCode(req, {
          userId: user.id, purpose: 'admin_login', channel: 'email', destination: user.email
        });
        return res.json({ requiresCode: true, localCode, message: 'Enter the additional administrator verification code sent to your email.' });
      } catch (error) {
        return res.status(error.status || 503).json({
          error: error.status ? error.message : 'Administrator verification is unavailable. Configure a working email provider before signing in.'
        });
      }
    }
    const session = createSession(user.id, req.get('user-agent'));
    setSessionCookie(res, session.token);
    addSecurityEvent(user.id, 'login', 'New sign-in completed.');
    sendSecurityAlert(user.id, 'ResolveTrack sign-in alert', 'A new sign-in to your account was completed. If this was not you, reset your password and review active sessions.');
    res.json({
      user: { id: user.id, email: user.email, name: user.name, role: user.role, department: user.department },
      responseTargetHours
    });
  });

  app.post('/api/auth/verify-admin', checkSameOrigin, limitAuthRequests, (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const user = db.prepare('SELECT id, email, name, role, department FROM users WHERE email = ? AND role = ?').get(email, 'admin');
    if (!user || !consumeCode({ userId: user.id, purpose: 'admin_login', channel: 'email', destination: email, code: req.body?.code })) {
      return res.status(400).json({ error: 'The administrator verification code is invalid or expired.' });
    }
    db.prepare('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?')
      .run(new Date().toISOString(), user.id);
    const session = createSession(user.id, req.get('user-agent'));
    setSessionCookie(res, session.token);
    addSecurityEvent(user.id, 'login', 'Administrator sign-in completed.');
    sendSecurityAlert(user.id, 'ResolveTrack sign-in alert', 'A new administrator sign-in was completed. If this was not you, reset your password and review active sessions.');
    res.json({ user, responseTargetHours });
  });

  function resolveRecoveryContact(value) {
    const contact = typeof value === 'string' ? value.trim() : '';
    if (EMAIL_PATTERN.test(contact)) {
      const email = contact.toLowerCase();
      const primary = db.prepare('SELECT id, email FROM users WHERE email = ? AND email_verified_at IS NOT NULL').get(email);
      if (primary) return { userId: primary.id, channel: 'email', destination: primary.email };
      const backup = db.prepare('SELECT id, backup_email AS email FROM users WHERE backup_email = ? AND backup_email_verified_at IS NOT NULL').get(email);
      if (backup) return { userId: backup.id, channel: 'email', destination: backup.email };
      return null;
    }
    const phone = normalizePhone(contact);
    if (!phone) return null;
    const primary = db.prepare('SELECT id, phone FROM users WHERE phone = ? AND phone_verified_at IS NOT NULL').get(phone);
    if (primary) return { userId: primary.id, channel: 'sms', destination: primary.phone };
    const backup = db.prepare('SELECT id, backup_phone AS phone FROM users WHERE backup_phone = ? AND backup_phone_verified_at IS NOT NULL').get(phone);
    return backup ? { userId: backup.id, channel: 'sms', destination: backup.phone } : null;
  }

  app.post('/api/auth/reset/request', checkSameOrigin, limitAuthRequests, async (req, res) => {
    const contact = resolveRecoveryContact(req.body?.contact);
    let localCode = null;
    if (contact) {
      try {
        localCode = await issueCode(req, { ...contact, purpose: 'password_reset' });
      } catch {
        // Keep this response neutral so account existence is not disclosed.
      }
    }
    res.json({
      message: 'If the account and verified recovery method match and a provider is available, a password reset code will be sent.',
      localCode
    });
  });

  app.post('/api/auth/reset/verify', checkSameOrigin, limitAuthRequests, (req, res) => {
    const contact = resolveRecoveryContact(req.body?.contact);
    if (!contact || !consumeCode({ ...contact, purpose: 'password_reset', code: req.body?.code })) {
      return res.status(400).json({ error: 'The reset code is invalid or expired.' });
    }
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO password_reset_grants (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(crypto.createHash('sha256').update(token).digest('hex'), contact.userId, Date.now() + 10 * 60 * 1000, Date.now());
    res.json({ resetToken: token });
  });

  app.post('/api/auth/reset/complete', checkSameOrigin, limitAuthRequests, (req, res) => {
    const token = req.body?.resetToken;
    const password = req.body?.password;
    const unmet = passwordRequirements(password);
    if (unmet.length) return res.status(400).json({ error: `Password requirements not met: ${unmet.join(', ')}.`, passwordRequirements: unmet });
    if (typeof token !== 'string' || token.length > 200) return res.status(400).json({ error: 'The reset session is invalid or expired.' });
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const grant = db.prepare(`
      SELECT password_reset_grants.user_id, password_reset_grants.expires_at,
        password_reset_grants.used_at, users.email
      FROM password_reset_grants JOIN users ON users.id = password_reset_grants.user_id
      WHERE password_reset_grants.token_hash = ?
    `).get(tokenHash);
    if (!grant || grant.used_at || grant.expires_at <= Date.now()) return res.status(400).json({ error: 'The reset session is invalid or expired.' });
    const transaction = db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), grant.user_id);
      db.prepare('UPDATE password_reset_grants SET used_at = ? WHERE token_hash = ?').run(Date.now(), tokenHash);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(grant.user_id);
      unlockLogin(grant.email);
      addSecurityEvent(grant.user_id, 'password_reset', 'Password reset completed.');
      db.prepare('UPDATE auth_codes SET consumed_at = ? WHERE user_id = ? AND consumed_at IS NULL')
        .run(Date.now(), grant.user_id);
    });
    transaction();
    sendSecurityAlert(grant.user_id, 'ResolveTrack password changed', 'The password for your account was changed. If this was not you, contact your ResolveTrack administrator.');
    res.json({ ok: true, message: 'Password changed. Sign in with your new password.' });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: req.user, responseTargetHours });
  });

  app.post('/api/auth/logout', checkSameOrigin, requireAuth, (req, res) => {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.sessionTokenHash);
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  app.get('/api/notifications/unsubscribe', (req, res) => {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    if (!token || token.length > 200) return res.status(400).send('Invalid unsubscribe link.');
    res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><title>ResolveTrack notifications</title><body><main><h1>Unsubscribe from optional updates</h1><p>This stops optional email and SMS complaint updates. In-app notifications remain enabled.</p><form method="post" action="/api/notifications/unsubscribe"><input type="hidden" name="token" value="${token}"><button type="submit">Unsubscribe</button></form></main></body></html>`);
  });

  app.post('/api/notifications/unsubscribe', express.urlencoded({ extended: false, limit: '2kb' }), checkSameOrigin, (req, res) => {
    const token = typeof req.body?.token === 'string' ? req.body.token
      : typeof req.query.token === 'string' ? req.query.token : '';
    if (!token || token.length > 200) return res.status(400).send('Invalid unsubscribe link.');
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    const user = db.prepare('SELECT id FROM users WHERE unsubscribe_token_hash = ?').get(hash);
    if (!user) return res.status(400).send('This unsubscribe link is invalid or has already been used.');
    db.prepare('UPDATE users SET notify_email = 0, notify_sms = 0, unsubscribe_token_hash = NULL WHERE id = ?').run(user.id);
    res.type('html').send('<!doctype html><html lang="en"><meta charset="utf-8"><title>ResolveTrack notifications</title><body><main><h1>You are unsubscribed</h1><p>Optional email and SMS complaint updates are turned off. In-app notifications remain enabled.</p></main></body></html>');
  });

  app.use('/api', requireAuth);
  app.use('/api', checkSameOrigin);

  app.post('/api/ai/chat', async (req, res) => {
    if (!aiApiKey) {
      return res.status(503).json({ error: 'AI chat is not configured on this server.' });
    }

    const messages = req.body?.messages;
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > 10
      || messages.some((message) => !message || !['user', 'assistant'].includes(message.role)
        || typeof message.content !== 'string' || !message.content.trim() || message.content.length > 2000)
      || messages[messages.length - 1]?.role !== 'user'
      || messages.reduce((total, message) => total + (typeof message?.content === 'string' ? message.content.length : 0), 0) > 6000) {
      return res.status(400).json({ error: 'Send up to 10 chat messages, with your latest message no longer than 2,000 characters.' });
    }

    try {
      const result = await rateLimitStore.take('ai', req.user.id, 10, 60 * 1000);
      if (!result.allowed) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))));
        return res.status(429).json({ error: 'You have reached the chat limit. Please try again in a minute.' });
      }
    } catch {
      console.error('AI chat rate limiting is unavailable; request rejected.');
      return res.status(503).json({ error: 'AI chat is temporarily unavailable. Please try again.' });
    }

    let providerResponse;
    try {
      providerResponse = await aiFetch(aiApiUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${aiApiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: aiModel,
          messages: [
            {
              role: 'system',
              content: 'You are ResolveTrack’s civic complaint assistant. Help people describe local service issues clearly, explain general reporting steps, and ask only relevant follow-up questions. Do not claim that a complaint was submitted or that you can access complaint records. Do not request passwords, verification codes, or unnecessary personal information. For immediate danger, tell the user to contact local emergency services. Keep answers concise and remind users that routing and advice must be verified by the relevant authority.'
            },
            ...messages.map(({ role, content }) => ({ role, content: content.trim() }))
          ],
          max_tokens: 500,
          temperature: 0.4
        }),
        signal: AbortSignal.timeout(20000)
      });
    } catch (error) {
      console.warn(`AI assistant provider request failed (${error.name === 'TimeoutError' ? 'timeout' : 'network error'}).`);
      return res.status(502).json({ error: 'AI chat is temporarily unavailable. Please try again.' });
    }

    if (!providerResponse.ok) {
      console.warn(`AI assistant provider returned HTTP ${providerResponse.status}.`);
      return res.status(502).json({ error: 'AI chat is temporarily unavailable. Please try again.' });
    }

    let providerBody;
    try {
      providerBody = await providerResponse.json();
    } catch {
      console.warn('AI assistant provider returned an invalid response.');
      return res.status(502).json({ error: 'AI chat returned an invalid response. Please try again.' });
    }
    const reply = providerBody?.choices?.[0]?.message?.content;
    if (typeof reply !== 'string' || !reply.trim() || reply.length > 4000) {
      console.warn('AI assistant provider response did not contain a valid reply.');
      return res.status(502).json({ error: 'AI chat returned an invalid response. Please try again.' });
    }
    res.json({ reply: reply.trim() });
  });

  app.get('/api/account', (req, res) => {
    const account = db.prepare(`
      SELECT id, email, email_verified_at AS emailVerifiedAt, phone, phone_verified_at AS phoneVerifiedAt,
        backup_email AS backupEmail, backup_email_verified_at AS backupEmailVerifiedAt,
        backup_phone AS backupPhone, backup_phone_verified_at AS backupPhoneVerifiedAt,
        email_visible_to_staff AS emailVisibleToStaff, phone_visible_to_staff AS phoneVisibleToStaff,
        notify_email AS notifyEmail, notify_sms AS notifySms, role, department
      FROM users WHERE id = ?
    `).get(req.user.id);
    const sessions = db.prepare(`
      SELECT session_id AS id, created_at AS createdAt, expires_at AS expiresAt, user_agent AS userAgent
      FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC
    `).all(req.user.id, Date.now()).map((session) => ({ ...session, current: session.id === req.sessionId }));
    const events = db.prepare(`
      SELECT event_type AS type, description, created_at AS createdAt
      FROM security_events WHERE user_id = ? ORDER BY id DESC LIMIT 20
    `).all(req.user.id);
    res.json({
      account: {
        ...account,
        emailVisibleToStaff: Boolean(account.emailVisibleToStaff),
        phoneVisibleToStaff: Boolean(account.phoneVisibleToStaff),
        notifyEmail: Boolean(account.notifyEmail),
        notifySms: Boolean(account.notifySms)
      },
      sessions,
      securityEvents: events
    });
  });

  app.put('/api/account/preferences', (req, res) => {
    const fields = ['emailVisibleToStaff', 'phoneVisibleToStaff', 'notifyEmail', 'notifySms'];
    if (fields.some((field) => typeof req.body?.[field] !== 'boolean')) {
      return res.status(400).json({ error: 'Choose true or false for each privacy and notification preference.' });
    }
    const account = db.prepare(`
      SELECT email_verified_at, phone_verified_at FROM users WHERE id = ?
    `).get(req.user.id);
    if (req.body.notifyEmail && !account.email_verified_at) return res.status(400).json({ error: 'Verify your email before enabling email notifications.' });
    if (req.body.notifySms && !account.phone_verified_at) return res.status(400).json({ error: 'Verify your phone before enabling SMS notifications.' });
    db.prepare(`
      UPDATE users SET email_visible_to_staff = ?, phone_visible_to_staff = ?, notify_email = ?, notify_sms = ?
      WHERE id = ?
    `).run(
      Number(req.body.emailVisibleToStaff),
      Number(req.body.phoneVisibleToStaff),
      Number(req.body.notifyEmail),
      Number(req.body.notifySms),
      req.user.id
    );
    res.json({ ok: true });
  });

  app.post('/api/account/password', (req, res) => {
    const currentPassword = req.body?.currentPassword;
    const newPassword = req.body?.newPassword;
    const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (typeof currentPassword !== 'string' || !verifyPassword(currentPassword, user.password_hash)) {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }
    const unmet = passwordRequirements(newPassword);
    if (unmet.length) return res.status(400).json({ error: `Password requirements not met: ${unmet.join(', ')}.`, passwordRequirements: unmet });
    const transaction = db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), req.user.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND session_id != ?').run(req.user.id, req.sessionId);
      unlockLogin(req.user.email);
      addSecurityEvent(req.user.id, 'password_changed', 'Password changed from account settings.');
    });
    transaction();
    sendSecurityAlert(req.user.id, 'ResolveTrack password changed', 'The password for your account was changed. If this was not you, reset your password and review active sessions.');
    res.json({ ok: true, message: 'Password changed. Other active sessions have been signed out.' });
  });

  app.post('/api/account/contact/request', checkSameOrigin, limitAuthRequests, async (req, res) => {
    const type = req.body?.type;
    const contactType = ['email', 'phone', 'backup_email', 'backup_phone'].includes(type) ? type : null;
    if (!contactType) return res.status(400).json({ error: 'Choose a supported contact type.' });
    const current = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (typeof req.body?.currentPassword !== 'string' || !verifyPassword(req.body.currentPassword, current.password_hash)) {
      return res.status(401).json({ error: 'Confirm your current password before changing contact details.' });
    }
    const isEmail = contactType.endsWith('email');
    const destination = isEmail
      ? (typeof req.body?.value === 'string' ? req.body.value.trim().toLowerCase() : '')
      : normalizePhone(req.body?.value);
    if (isEmail ? (!EMAIL_PATTERN.test(destination) || destination.length > 254) : !destination) {
      return res.status(400).json({ error: isEmail ? 'Enter a valid email address.' : 'Enter a valid phone number in international format, such as +15551234567.' });
    }
    const column = contactType === 'email' ? 'email'
      : contactType === 'phone' ? 'phone'
        : contactType === 'backup_email' ? 'backup_email' : 'backup_phone';
    const contactRows = isEmail
      ? db.prepare('SELECT id, email, backup_email FROM users WHERE email = ? OR backup_email = ?').all(destination, destination)
      : db.prepare('SELECT id, phone, backup_phone FROM users WHERE phone = ? OR backup_phone = ?').all(destination, destination);
    const conflict = contactRows.some((person) => person.id !== req.user.id || person[column] !== destination);
    if (conflict) return res.status(409).json({ error: 'This contact is already associated with another account or contact method.' });
    const channel = isEmail ? 'email' : 'sms';
    try {
      const localCode = await issueCode(req, {
        userId: req.user.id,
        purpose: contactType === 'email' ? 'email_change' : contactType === 'phone' ? 'phone_change' : contactType,
        channel,
        destination
      });
      res.json({ message: 'A verification code has been sent to the new contact method.', localCode });
    } catch (error) {
      res.status(error.status || 503).json({
        error: error.status ? error.message : `${isEmail ? 'Email' : 'SMS'} verification is unavailable. Check provider setup and try again.`
      });
    }
  });

  app.post('/api/account/contact/verify', limitAuthRequests, (req, res) => {
    const type = req.body?.type;
    const contactType = ['email', 'phone', 'backup_email', 'backup_phone'].includes(type) ? type : null;
    if (!contactType) return res.status(400).json({ error: 'Choose a supported contact type.' });
    const isEmail = contactType.endsWith('email');
    const destination = isEmail
      ? (typeof req.body?.value === 'string' ? req.body.value.trim().toLowerCase() : '')
      : normalizePhone(req.body?.value);
    const purpose = contactType === 'email' ? 'email_change' : contactType === 'phone' ? 'phone_change' : contactType;
    const valueColumn = contactType === 'email' ? 'email'
      : contactType === 'phone' ? 'phone'
        : contactType === 'backup_email' ? 'backup_email' : 'backup_phone';
    const contactRows = isEmail
      ? db.prepare('SELECT id, email, backup_email FROM users WHERE email = ? OR backup_email = ?').all(destination, destination)
      : db.prepare('SELECT id, phone, backup_phone FROM users WHERE phone = ? OR backup_phone = ?').all(destination, destination);
    if (contactRows.some((person) => person.id !== req.user.id || person[valueColumn] !== destination)) {
      return res.status(409).json({ error: 'This contact is already associated with another account or contact method.' });
    }
    if (!consumeCode({
      userId: req.user.id,
      purpose,
      channel: isEmail ? 'email' : 'sms',
      destination,
      code: req.body?.code
    })) return res.status(400).json({ error: 'The verification code is invalid or expired.' });
    const verifiedColumn = `${valueColumn}_verified_at`;
    const transaction = db.transaction(() => {
      db.prepare(`UPDATE users SET ${valueColumn} = ?, ${verifiedColumn} = ? WHERE id = ?`)
        .run(destination, new Date().toISOString(), req.user.id);
      addSecurityEvent(req.user.id, 'contact_verified', `${contactType.replace('_', ' ')} verified.`);
    });
    transaction();
    res.json({ ok: true, message: 'Contact method verified.' });
  });

  app.get('/api/sessions', (req, res) => {
    const sessions = db.prepare(`
      SELECT session_id AS id, created_at AS createdAt, expires_at AS expiresAt, user_agent AS userAgent
      FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC
    `).all(req.user.id, Date.now()).map((session) => ({ ...session, current: session.id === req.sessionId }));
    res.json(sessions);
  });

  app.post('/api/sessions/revoke-others', (req, res) => {
    const result = db.prepare('DELETE FROM sessions WHERE user_id = ? AND session_id != ?').run(req.user.id, req.sessionId);
    addSecurityEvent(req.user.id, 'sessions_revoked', 'Other active sessions were signed out.');
    res.json({ ok: true, revoked: result.changes });
  });

  app.delete('/api/sessions/:sessionId', (req, res) => {
    const session = db.prepare('SELECT token_hash FROM sessions WHERE session_id = ? AND user_id = ?').get(req.params.sessionId, req.user.id);
    if (!session) return res.status(404).json({ error: 'Active session not found.' });
    db.prepare('DELETE FROM sessions WHERE session_id = ? AND user_id = ?').run(req.params.sessionId, req.user.id);
    if (req.params.sessionId === req.sessionId) clearSessionCookie(res);
    addSecurityEvent(req.user.id, 'session_revoked', 'An active session was signed out.');
    res.json({ ok: true });
  });

  app.get('/api/staff', (req, res) => {
    if (!['staff', 'admin'].includes(req.user.role)) return res.status(403).json({ error: 'Only department staff and administrators can view staff assignments.' });
    const staff = req.user.role === 'admin'
      ? db.prepare('SELECT id, name, department FROM users WHERE role = ? ORDER BY department, name').all('staff')
      : db.prepare('SELECT id, name, department FROM users WHERE role = ? AND department = ? ORDER BY name').all('staff', req.user.department);
    res.json(staff);
  });

  app.get('/api/complaints', (req, res) => {
    const clauses = [];
    const params = [];
    if (req.user.role === 'citizen') {
      clauses.push('owner_id = ?');
      params.push(req.user.id);
    } else if (req.user.role === 'staff') {
      clauses.push('department = ?');
      params.push(req.user.department);
      clauses.push('owner_id IS NOT NULL');
    }
    const department = req.query.department;
    if (department) {
      if (!Object.values(DEPARTMENTS).includes(department)) return res.status(400).json({ error: 'Unknown department filter.' });
      if (req.user.role === 'staff' && department !== req.user.department) return res.status(403).json({ error: 'You can only view your department queue.' });
      clauses.push('department = ?');
      params.push(department);
    }
    if (req.query.status) {
      if (!STATUSES.includes(req.query.status)) return res.status(400).json({ error: 'Unknown status filter.' });
      clauses.push('status = ?');
      params.push(req.query.status);
    }
    if (req.query.from) {
      if (!validDate(req.query.from)) return res.status(400).json({ error: 'Start date must use YYYY-MM-DD.' });
      clauses.push('created_at >= ?');
      params.push(`${req.query.from}T00:00:00.000Z`);
    }
    if (req.query.to) {
      if (!validDate(req.query.to)) return res.status(400).json({ error: 'End date must use YYYY-MM-DD.' });
      clauses.push('created_at < ?');
      params.push(new Date(Date.parse(`${req.query.to}T00:00:00.000Z`) + 86400000).toISOString());
    }
    if (req.query.from && req.query.to && req.query.from > req.query.to) return res.status(400).json({ error: 'Start date must not be after end date.' });
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db.prepare(`SELECT * FROM complaints ${where} ORDER BY updated_at DESC`).all(...params);
    res.json(rows.map((row) => complaintResponse(row, req.user)));
  });

  app.post('/api/complaints', (req, res) => {
    if (req.user.role !== 'citizen') return res.status(403).json({ error: 'Only citizen accounts can submit a complaint.' });
    const title = normalizeText(req.body?.title, 100);
    const category = req.body?.category;
    const location = normalizeText(req.body?.location, 140);
    const description = normalizeText(req.body?.description, 1500);
    const rawContact = req.body?.contact === undefined || req.body.contact === null ? '' : req.body.contact;
    const contact = typeof rawContact === 'string' ? rawContact.replace(/\s+/g, ' ').trim() : null;
    if (!title || !CATEGORIES.includes(category) || !location || !description || contact === null || contact.length > 100) {
      return res.status(400).json({ error: 'Enter a title, valid category, location, and description. Contact details must be 100 characters or fewer.' });
    }
    if (/[\r\n]/.test(contact)) return res.status(400).json({ error: 'Contact details must be a single line.' });
    const id = `CMP-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
    const createdAt = new Date().toISOString();
    const department = DEPARTMENTS[category];
    const transaction = db.transaction(() => {
      db.prepare(`
        INSERT INTO complaints (
          id, title, category, department, location, description, status, assigned,
          contact, evidence, history, created_at, updated_at, owner_id
        ) VALUES (?, ?, ?, ?, ?, ?, 'Submitted', 'Unassigned', ?, '[]', '[]', ?, ?, ?)
      `).run(id, title, category, department, location, description, contact, createdAt, createdAt, req.user.id);
      db.prepare(`
        INSERT INTO action_history (complaint_id, actor_id, actor_name, title, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?), (?, NULL, 'System', ?, ?, ?)
      `).run(
        id, req.user.id, req.user.name, 'Complaint submitted', 'Complaint registered successfully.', createdAt,
        id, 'Department selected', `Routed to ${department} based on category.`, createdAt
      );
      notifyUser(req.user.id, id, `Complaint ${id} was submitted successfully and routed to ${department}.`);
      notifyDepartmentStaff(department, id, `New ${category.toLowerCase()} complaint ${id} is in your queue.`, req.user.id);
    });
    transaction();
    const row = getComplaintRow(id);
    res.status(201).json(complaintResponse(row, req.user, true));
  });

  app.get('/api/complaints/:id', (req, res) => {
    const row = getComplaintRow(req.params.id);
    if (!row) return res.status(404).json({ error: 'Complaint not found.' });
    if (!complaintAccess(row, req.user)) return res.status(404).json({ error: 'Complaint not found.' });
    res.json(complaintResponse(row, req.user, true));
  });

  app.patch('/api/complaints/:id', (req, res) => {
    const row = getComplaintRow(req.params.id);
    if (!row) return res.status(404).json({ error: 'Complaint not found.' });
    if (!complaintAccess(row, req.user)) return res.status(404).json({ error: 'Complaint not found.' });
    const body = req.body || {};
    const note = normalizeText(body.note, 1000);
    const hasStatus = Object.prototype.hasOwnProperty.call(body, 'status');
    const hasAssignment = Object.prototype.hasOwnProperty.call(body, 'assignedUserId');
    if (!hasStatus && !hasAssignment) return res.status(400).json({ error: 'Provide a status or staff assignment to update.' });
    if (!note) return res.status(400).json({ error: 'An action note is required for every update.' });

    let nextStatus = row.status;
    let nextAssignedId = row.assigned_user_id || null;
    let nextAssignedName = row.assigned || 'Unassigned';
    const changes = [];
    if (req.user.role === 'citizen') {
      if (hasAssignment || !hasStatus || !['Escalated', 'Reopened'].includes(body.status)) {
        return res.status(403).json({ error: 'Citizens can only escalate or reopen their own complaint.' });
      }
      if (body.status === 'Reopened' && row.status !== 'Resolved') return res.status(400).json({ error: 'Only resolved complaints can be reopened.' });
      if (body.status === 'Escalated' && ['Resolved', 'Escalated'].includes(row.status)) return res.status(400).json({ error: 'This complaint cannot be escalated from its current status.' });
      nextStatus = body.status;
      changes.push({ title: body.status === 'Escalated' ? 'Complaint escalated' : 'Complaint reopened', note });
    } else {
      if (hasStatus) {
        if (!STATUSES.includes(body.status)) return res.status(400).json({ error: 'Choose a valid complaint status.' });
        if (body.status === 'Submitted') return res.status(400).json({ error: 'Submitted is the initial status and cannot be selected as an update.' });
        if (body.status === 'Reopened' && row.status !== 'Resolved') return res.status(400).json({ error: 'Only resolved complaints can be reopened.' });
        nextStatus = body.status;
        if (nextStatus !== row.status) changes.push({ title: `Status changed to ${nextStatus}`, note });
      }
      if (hasAssignment) {
        if (req.user.role === 'staff' && req.user.department !== row.department) return res.status(403).json({ error: 'You can only assign staff in your department.' });
        if (body.assignedUserId === null || body.assignedUserId === '') {
          nextAssignedId = null;
          nextAssignedName = 'Unassigned';
        } else if (typeof body.assignedUserId === 'string') {
          const assignedUser = db.prepare('SELECT id, name, department FROM users WHERE id = ? AND role = ?').get(body.assignedUserId, 'staff');
          if (!assignedUser || assignedUser.department !== row.department) return res.status(400).json({ error: 'Choose an active staff member in this complaint’s department.' });
          nextAssignedId = assignedUser.id;
          nextAssignedName = assignedUser.name;
        } else {
          return res.status(400).json({ error: 'Invalid staff assignment.' });
        }
        if (nextAssignedId !== (row.assigned_user_id || null)) {
          changes.push({
            title: nextAssignedId ? `Assigned to ${nextAssignedName}` : 'Staff assignment cleared',
            note
          });
        }
      }
    }
    if (changes.length === 0) return res.status(400).json({ error: 'The requested update does not change this complaint.' });

    const updatedAt = new Date().toISOString();
    const resolvedAt = nextStatus === 'Resolved'
      ? (row.status === 'Resolved' && row.resolved_at ? row.resolved_at : updatedAt)
      : null;
    const firstResponseAt = req.user.role === 'citizen'
      ? row.first_response_at || null
      : row.first_response_at || updatedAt;
    const transaction = db.transaction(() => {
      db.prepare(`
        UPDATE complaints SET status = ?, assigned = ?, assigned_user_id = ?, resolved_at = ?,
          first_response_at = ?, updated_at = ?
        WHERE id = ?
      `).run(nextStatus, nextAssignedName, nextAssignedId, resolvedAt, firstResponseAt, updatedAt, row.id);
      const addHistory = db.prepare(`
        INSERT INTO action_history (complaint_id, actor_id, actor_name, title, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const change of changes) addHistory.run(row.id, req.user.id, req.user.name, change.title, change.note, updatedAt);
      if (nextStatus !== row.status) {
        if (row.owner_id !== req.user.id) notifyUser(row.owner_id, row.id, `Complaint ${row.id} status changed to ${nextStatus}.`);
        if (req.user.role === 'citizen') {
          notifyDepartmentStaff(row.department, row.id, `Complaint ${row.id} was ${nextStatus.toLowerCase()} by its citizen.`, req.user.id);
          notifyUser(row.owner_id, row.id, `Complaint ${row.id} was ${nextStatus.toLowerCase()} successfully.`);
        }
      }
      if (nextAssignedId && nextAssignedId !== (row.assigned_user_id || null)) {
        notifyUser(nextAssignedId, row.id, `Complaint ${row.id} was assigned to you.`);
      }
    });
    transaction();
    res.json(complaintResponse(getComplaintRow(row.id), req.user, true));
  });

  app.post('/api/complaints/:id/evidence', express.raw({ type: () => true, limit: MAX_EVIDENCE_BYTES }), (req, res) => {
    const row = getComplaintRow(req.params.id);
    if (!row) return res.status(404).json({ error: 'Complaint not found.' });
    if (!complaintAccess(row, req.user)) return res.status(404).json({ error: 'Complaint not found.' });
    const evidenceCount = db.prepare('SELECT COUNT(*) AS count FROM evidence WHERE complaint_id = ?').get(row.id).count;
    if (evidenceCount >= MAX_EVIDENCE_PER_COMPLAINT) {
      return res.status(400).json({
        error: `A complaint can have at most ${MAX_EVIDENCE_PER_COMPLAINT} evidence file${MAX_EVIDENCE_PER_COMPLAINT === 1 ? '' : 's'}.`
      });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'Choose a non-empty image or video file.' });
    const mime = (req.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!MIME_EXTENSIONS[mime] || !validEvidenceSignature(req.body, mime)) {
      return res.status(415).json({ error: 'Supported evidence: JPEG, PNG, GIF, WebP, MP4, or WebM files.' });
    }
    const rawName = req.get('x-file-name') || `evidence${MIME_EXTENSIONS[mime]}`;
    let decodedName;
    try {
      decodedName = decodeURIComponent(rawName);
    } catch {
      return res.status(400).json({ error: 'Invalid evidence filename.' });
    }
    const name = path.basename(decodedName).replace(/[^\w .()\-]/g, '_').slice(0, 160) || `evidence${MIME_EXTENSIONS[mime]}`;
    let decodedDescription;
    try {
      decodedDescription = decodeURIComponent(req.get('x-file-description') || '');
    } catch {
      return res.status(400).json({ error: 'Invalid evidence description encoding.' });
    }
    if (decodedDescription.length > MAX_EVIDENCE_DESCRIPTION_LENGTH) {
      return res.status(400).json({ error: `Evidence descriptions must be ${MAX_EVIDENCE_DESCRIPTION_LENGTH} characters or fewer.` });
    }
    const description = normalizeText(decodedDescription, MAX_EVIDENCE_DESCRIPTION_LENGTH);
    const id = crypto.randomUUID();
    const storageName = `${id}${MIME_EXTENSIONS[mime]}`;
    const createdAt = new Date().toISOString();
    const filePath = path.join(resolvedEvidenceDir, storageName);
    let freeBytes;
    try {
      const stats = fs.statfsSync(resolvedEvidenceDir);
      freeBytes = stats.bavail * stats.bsize;
    } catch {
      console.error('Evidence disk capacity could not be checked; upload rejected.');
      return res.status(503).json({ error: 'Evidence storage is temporarily unavailable.' });
    }
    if (freeBytes - req.body.length < minFreeDiskBytes) {
      return res.status(507).json({ error: 'Evidence storage is low on disk space. Contact an administrator.' });
    }
    try {
      fs.writeFileSync(filePath, req.body, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch {
        console.error('A partial evidence upload could not be removed; inspect the evidence directory for orphaned files.');
      }
      if (error.code === 'ENOSPC') {
        return res.status(507).json({ error: 'Evidence storage is full. Contact an administrator.' });
      }
      throw error;
    }
    const saveEvidence = db.transaction(() => {
      const usedBytes = db.prepare('SELECT COALESCE(SUM(size_bytes), 0) AS bytes FROM evidence').get().bytes;
      if (usedBytes + req.body.length > maxEvidenceStorageBytes) return false;
      db.prepare(`
        INSERT INTO evidence (
          id, complaint_id, original_name, mime_type, size_bytes, storage_name, description, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, row.id, name, mime, req.body.length, storageName, description, createdAt);
      return true;
    });
    let saved;
    try {
      saved = saveEvidence.immediate();
    } catch (error) {
      fs.unlinkSync(filePath);
      throw error;
    }
    if (!saved) {
      fs.unlinkSync(filePath);
      return res.status(507).json({ error: 'Evidence storage has reached its configured limit. Contact an administrator.' });
    }
    res.status(201).json({
      id, name, type: mime, size: req.body.length, description, createdAt,
      url: `/api/evidence/${encodeURIComponent(id)}`
    });
  });

  app.get('/api/evidence/:id', (req, res) => {
    const file = db.prepare(`
      SELECT evidence.*, complaints.owner_id, complaints.department
      FROM evidence JOIN complaints ON complaints.id = evidence.complaint_id
      WHERE evidence.id = ?
    `).get(req.params.id);
    if (!file || !complaintAccess(file, req.user)) return res.status(404).json({ error: 'Evidence not found.' });
    const filePath = path.join(resolvedEvidenceDir, path.basename(file.storage_name));
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Evidence file is unavailable.' });
    res.set({
      'Content-Type': file.mime_type,
      'Content-Length': String(file.size_bytes),
      'Content-Disposition': 'inline',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    fs.createReadStream(filePath).pipe(res);
  });

  app.get('/api/notifications', (req, res) => {
    const notifications = db.prepare(`
      SELECT id, complaint_id AS complaintId, message, created_at AS createdAt, read_at AS readAt
      FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50
    `).all(req.user.id);
    res.json(notifications);
  });

  app.patch('/api/notifications/:id/read', (req, res) => {
    const result = db.prepare(`
      UPDATE notifications SET read_at = ?
      WHERE id = ? AND user_id = ? AND read_at IS NULL
    `).run(new Date().toISOString(), req.params.id, req.user.id);
    if (!result.changes) return res.status(404).json({ error: 'Unread notification not found.' });
    res.json({ ok: true });
  });

  app.get('/api/reports', (req, res) => {
    const allowed = new URLSearchParams();
    for (const key of ['from', 'to', 'department']) {
      if (req.query[key]) allowed.set(key, req.query[key]);
    }
    const clauses = [];
    const params = [];
    if (req.user.role === 'citizen') {
      clauses.push('owner_id = ?');
      params.push(req.user.id);
    } else if (req.user.role === 'staff') {
      clauses.push('department = ?');
      params.push(req.user.department);
      clauses.push('owner_id IS NOT NULL');
    }
    if (allowed.has('department')) {
      const department = allowed.get('department');
      if (!Object.values(DEPARTMENTS).includes(department)) return res.status(400).json({ error: 'Unknown department filter.' });
      if (req.user.role === 'staff' && department !== req.user.department) return res.status(403).json({ error: 'You can only report on your department.' });
      clauses.push('department = ?');
      params.push(department);
    }
    if (allowed.has('from')) {
      if (!validDate(allowed.get('from'))) return res.status(400).json({ error: 'Start date must use YYYY-MM-DD.' });
      clauses.push('created_at >= ?');
      params.push(`${allowed.get('from')}T00:00:00.000Z`);
    }
    if (allowed.has('to')) {
      if (!validDate(allowed.get('to'))) return res.status(400).json({ error: 'End date must use YYYY-MM-DD.' });
      clauses.push('created_at < ?');
      params.push(new Date(Date.parse(`${allowed.get('to')}T00:00:00.000Z`) + 86400000).toISOString());
    }
    if (allowed.has('from') && allowed.has('to') && allowed.get('from') > allowed.get('to')) {
      return res.status(400).json({ error: 'Start date must not be after end date.' });
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db.prepare(`SELECT status, category, department, created_at, resolved_at FROM complaints ${where}`).all(...params);
    const countBy = (field) => rows.reduce((counts, row) => {
      counts[row[field]] = (counts[row[field]] || 0) + 1;
      return counts;
    }, {});
    const durations = rows.filter((row) => row.resolved_at)
      .map((row) => Date.parse(row.resolved_at) - Date.parse(row.created_at))
      .filter((duration) => Number.isFinite(duration) && duration >= 0);
    res.json({
      total: rows.length,
      byStatus: countBy('status'),
      byCategory: countBy('category'),
      byDepartment: countBy('department'),
      resolvedCount: durations.length,
      averageResolutionHours: durations.length
        ? Math.round(durations.reduce((sum, duration) => sum + duration, 0) / durations.length / 3600000 * 10) / 10
        : null
    });
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'API route not found.' }));
  app.use(express.static(path.join(__dirname, 'squid4'), { index: 'index.html', dotfiles: 'deny' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request exceeds the allowed size.' });
    if (error instanceof SyntaxError && error.status === 400 && Object.prototype.hasOwnProperty.call(error, 'body')) {
      return res.status(400).json({ error: 'Request body must be valid JSON.' });
    }
    console.error('Request failed:', error);
    res.status(500).json({ error: 'The request could not be completed. Please try again.' });
  });

  return {
    app,
    db,
    close: () => {
      isClosed = true;
      db.close();
    },
    responseTargetHours,
    unlockLogin
  };
}

if (require.main === module) {
  const { app } = createApplication();
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => {
    console.log(`ResolveTrack running at http://localhost:${port}`);
  });
}

module.exports = {
  createApplication,
  hashPassword,
  verifyPassword,
  passwordRequirements,
  DEPARTMENTS,
  CATEGORIES,
  STATUSES
};
