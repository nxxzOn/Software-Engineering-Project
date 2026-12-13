'use strict';
// Node.js backend only. Never import this module from index.html.
const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const scryptAsync = promisify(scrypt);

const PREFIX = 'scrypt';
const KEY_LENGTH = 64;
const SALT_BYTES = 16;
const MIN_PASSWORD_LENGTH = 8;
const MAX_SIGNUP_PASSWORD_LENGTH = 255;
const MAX_VERIFICATION_PASSWORD_BYTES = 1024;

function passwordValidationError(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return 'Use at least 8 characters in your password.';
  }
  if (password.length > MAX_SIGNUP_PASSWORD_LENGTH) {
    return 'Use no more than 255 characters in your password.';
  }
  if (/[^!-~]/.test(password)) {
    return 'Use only English letters, digits (0–9), and symbols. Spaces are not allowed.';
  }
  const missing = [];
  if (!/[A-Z]/.test(password)) missing.push('one uppercase English letter');
  if (!/[0-9]/.test(password)) missing.push('one digit');
  if (!/[^A-Za-z0-9]/.test(password)) missing.push('one symbol');
  return missing.length ? 'Add at least ' + missing.join(', ') + ' to your password.' : null;
}

async function hashPassword(password) {
  const message = passwordValidationError(password);
  if (message) throw new TypeError(message);
  const salt = randomBytes(SALT_BYTES);
  const derived = await scryptAsync(password, salt, KEY_LENGTH);
  return `${PREFIX}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > MAX_VERIFICATION_PASSWORD_BYTES ||
      typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== PREFIX ||
      !/^[a-f0-9]{32}$/.test(parts[1]) || !/^[a-f0-9]{128}$/.test(parts[2])) return false;
  const expected = Buffer.from(parts[2], 'hex');
  const actual = await scryptAsync(password, Buffer.from(parts[1], 'hex'), KEY_LENGTH);
  return timingSafeEqual(expected, actual);
}

module.exports = { hashPassword, verifyPassword, passwordValidationError };
