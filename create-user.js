'use strict';

const crypto = require('node:crypto');
const readline = require('node:readline');
const { createApplication, hashPassword, passwordRequirements, DEPARTMENTS } = require('./server');

function readHidden(prompt) {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
    return Promise.reject(new Error('Provisioning accounts requires an interactive terminal for password entry.'));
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
        reject(new Error('Account creation cancelled.'));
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

function parseArguments(args) {
  const result = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (!key.startsWith('--') || !args[index + 1] || args[index + 1].startsWith('--')) {
      throw new Error('Usage: npm run create-user -- --email EMAIL --role staff|admin [--name NAME] [--department DEPARTMENT]');
    }
    result[key.slice(2)] = args[index + 1];
    index += 1;
  }
  return result;
}

async function main() {
  const args = parseArguments(process.argv.slice(2));
  const name = args.name || (await ask('Full name: ')).trim();
  const email = (args.email || (await ask('Email: ')).trim()).toLowerCase();
  const role = args.role || (await ask('Role (staff/admin): ')).trim();
  const department = args.department || (role === 'staff' ? (await ask(`Department (${[...new Set(Object.values(DEPARTMENTS))].join(' / ')}): `)).trim() : null);
  if (!name || name.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new Error('Provide a valid name and email address.');
  }
  if (!['staff', 'admin'].includes(role)) throw new Error('Only staff and admin accounts can be provisioned from this command.');
  if ((role === 'staff' && !Object.values(DEPARTMENTS).includes(department)) || (role === 'admin' && department)) {
    throw new Error('Staff need a valid department. Admin accounts must not have a department.');
  }
  const password = await readHidden('Password (8+ characters; upper, lower, number, special): ');
  const unmet = passwordRequirements(password);
  if (unmet.length) throw new Error(`Password requirements not met: ${unmet.join(', ')}.`);

  const { db, close } = createApplication();
  try {
    const createdAt = new Date().toISOString();
    db.prepare(`
      INSERT INTO users (id, email, name, password_hash, role, department, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(crypto.randomUUID(), email, name.trim(), hashPassword(password), role, department, createdAt);
    console.log(`Created ${role} account for ${email}${department ? ` (${department})` : ''}.`);
    console.log(role === 'admin'
      ? 'The account email must be verified by the mandatory administrator sign-in code.'
      : 'The account email is not verified. Sign in with this password to receive an email verification code.');
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new Error('An account with this email already exists.');
    throw error;
  } finally {
    close();
  }
}

function ask(prompt) {
  const interfaceInstance = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => interfaceInstance.question(prompt, (answer) => {
    interfaceInstance.close();
    resolve(answer);
  }));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
