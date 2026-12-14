'use strict';

const crypto = require('node:crypto');
const readline = require('node:readline');
const { createApplication, hashPassword, passwordRequirements } = require('./server');
const { createMessagingService } = require('./messaging');

function ask(prompt) {
  const interfaceInstance = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => interfaceInstance.question(prompt, (answer) => {
    interfaceInstance.close();
    resolve(answer);
  }));
}

function readHidden(prompt) {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
    return Promise.reject(new Error('Account recovery requires an interactive terminal for password entry.'));
  }
  return new Promise((resolve, reject) => {
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    let value = '';
    process.stdout.write(prompt);
    const onKeypress = (character, key = {}) => {
      if (key.ctrl && key.name === 'c') {
        process.stdin.removeListener('keypress', onKeypress);
        process.stdin.setRawMode(false);
        process.stdout.write('\n');
        reject(new Error('Account recovery cancelled.'));
      } else if (key.name === 'return' || key.name === 'enter') {
        process.stdin.removeListener('keypress', onKeypress);
        process.stdin.setRawMode(false);
        process.stdout.write('\n');
        resolve(value);
      } else if (key.name === 'backspace') {
        value = value.slice(0, -1);
        process.stdout.write('\b \b');
      } else if (!key.ctrl && !key.meta && character) {
        value += character;
        process.stdout.write('*');
      }
    };
    process.stdin.on('keypress', onKeypress);
  });
}

async function main() {
  const operator = process.env.RESOLVETRACK_OPERATOR_ID?.trim();
  if (!operator || operator.length > 100) {
    throw new Error('Set RESOLVETRACK_OPERATOR_ID to your named operator ID before using recovery.');
  }
  const email = (process.argv[2] || (await ask('Existing account email: ')).trim()).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('Enter a valid existing account email.');
  const confirmation = await ask('Confirm that identity was verified under your organization recovery procedure (type RECOVER): ');
  if (confirmation !== 'RECOVER') throw new Error('Account recovery cancelled.');
  const password = await readHidden('New password (8+ characters; upper, lower, number, special): ');
  const repeat = await readHidden('Re-enter new password: ');
  const unmet = passwordRequirements(password);
  if (unmet.length) throw new Error(`Password requirements not met: ${unmet.join(', ')}.`);
  if (password !== repeat) throw new Error('Passwords do not match.');

  const { db, close, unlockLogin } = createApplication();
  try {
    const user = db.prepare(`
      SELECT id, email, email_verified_at, phone, phone_verified_at
      FROM users WHERE email = ?
    `).get(email);
    if (!user) throw new Error('No account was found for that email.');
    const transaction = db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), user.id);
      unlockLogin(email);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
      db.prepare('UPDATE password_reset_grants SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(Date.now(), user.id);
      db.prepare('UPDATE auth_codes SET consumed_at = ? WHERE user_id = ? AND consumed_at IS NULL').run(Date.now(), user.id);
      db.prepare(`
        INSERT INTO security_events (user_id, actor, event_type, description, created_at)
        VALUES (?, ?, 'operator_recovery', 'Password reset after operator-verified account recovery.', ?)
      `).run(user.id, operator, new Date().toISOString());
      db.prepare(`
        INSERT INTO notifications (id, user_id, message, created_at)
        VALUES (?, ?, 'An operator-assisted account recovery occurred. If you did not request this, contact ResolveTrack support.', ?)
      `).run(crypto.randomUUID(), user.id, new Date().toISOString());
    });
    transaction();
    const messaging = createMessagingService();
    const alert = 'An operator-assisted password recovery occurred. Sign in, change this temporary password, and review recovery contacts and active sessions. Contact ResolveTrack support if this was not you.';
    if (user.email_verified_at) {
      try {
        await messaging.sendEmail(user.email, 'ResolveTrack account recovery alert', alert);
      } catch {
        console.warn('Account recovery email notification failed; the event is recorded in the account security log.');
      }
    }
    if (user.phone_verified_at && user.phone) {
      try {
        await messaging.sendSms(user.phone, `ResolveTrack security alert: ${alert}`);
      } catch {
        console.warn('Account recovery SMS notification failed; the event is recorded in the account security log.');
      }
    }
    console.log('Password reset and active sessions revoked. Notify the account holder through the verified support process; they should sign in, change the temporary password, and update recovery contacts.');
  } finally {
    close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
