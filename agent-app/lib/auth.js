"use strict";
// Logins of the CMCG Agent app. Accounts live on this laptop only: a username, the
// name shown, the CRM agent it is linked to and a scrypt hash of the password (never
// the password, never sent anywhere). The admin login (username "admin") is kept in
// config.json; it opens every account of this PC. Sessions are random tokens held in
// memory, in an HttpOnly cookie: closing the app logs everybody out.
const crypto = require("crypto");

const ADMIN = "admin";
const COOKIE = "cmcg_agent";
const SESSION_MS = 12 * 60 * 60 * 1000;
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const MIN_PASSWORD = 6;

const cleanUsername = (value) => String(value || "").trim().toLowerCase().slice(0, 40);
function usernameError(username) {
  if (!USERNAME_RE.test(username)) return "Nom d'utilisateur : 3 à 30 lettres ou chiffres (sans espace ni accent ; . _ - permis).";
  if (username === ADMIN) return "« admin » est réservé à l'administrateur.";
  return "";
}
function passwordError(password) {
  const text = String(password || "");
  if (text.length < MIN_PASSWORD) return `Mot de passe : au moins ${MIN_PASSWORD} caractères.`;
  if (text.length > 200) return "Mot de passe trop long.";
  return "";
}

function scrypt(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, 32, SCRYPT, (error, key) => (error ? reject(error) : resolve(key)));
  });
}
async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  return { salt, hash: (await scrypt(password, salt)).toString("hex") };
}
async function verifyPassword(password, record) {
  if (!record?.salt || !/^[a-f0-9]{64}$/.test(String(record.hash || ""))) return false;
  const test = await scrypt(String(password || "").slice(0, 200), record.salt);
  const stored = Buffer.from(record.hash, "hex");
  return stored.length === test.length && crypto.timingSafeEqual(stored, test);
}

// Wrong passwords: 5 tries per username, then a one-minute pause (also 30 tries
// in all within 10 minutes), so nobody can try passwords one after the other.
class Guard {
  constructor({ perUser = 5, global = 30, lockMs = 60 * 1000, windowMs = 10 * 60 * 1000 } = {}) {
    Object.assign(this, { perUser, global, lockMs, windowMs });
    this.users = new Map();
    this.all = [];
  }
  blocked(username, now = Date.now()) {
    this.all = this.all.filter((at) => now - at < this.windowMs);
    const entry = this.users.get(username);
    if (entry && entry.until > now) return true;
    return this.all.length >= this.global && now - this.all[this.all.length - 1] < this.lockMs;
  }
  fail(username, now = Date.now()) {
    this.all.push(now);
    const entry = this.users.get(username) || { count: 0, until: 0 };
    entry.count += 1;
    if (entry.count >= this.perUser) { entry.until = now + this.lockMs; entry.count = 0; }
    this.users.set(username, entry);
    if (this.users.size > 500) this.users.clear();
  }
  success(username) { this.users.delete(username); }
}

class Sessions {
  constructor({ ttlMs = SESSION_MS } = {}) { this.ttlMs = ttlMs; this.map = new Map(); }
  create(data, now = Date.now()) {
    const token = crypto.randomBytes(32).toString("hex");
    this.map.set(token, { ...data, createdAt: now, seenAt: now });
    if (this.map.size > 200) this.map.delete(this.map.keys().next().value);
    return token;
  }
  get(token, now = Date.now()) {
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
    const session = this.map.get(token);
    if (!session) return null;
    if (now - session.seenAt > this.ttlMs) { this.map.delete(token); return null; }
    session.seenAt = now;
    return session;
  }
  drop(token) { this.map.delete(token); }
  dropWhere(test) { [...this.map.entries()].forEach(([token, session]) => { if (test(session)) this.map.delete(token); }); }
}

function tokenOf(req) {
  const header = String(req.headers.cookie || "");
  const pair = header.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE}=`));
  return pair ? pair.slice(COOKIE.length + 1) : "";
}
const cookieFor = (token) => `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.round(SESSION_MS / 1000)}`;
const clearCookie = () => `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;

module.exports = {
  ADMIN, MIN_PASSWORD, cleanUsername, usernameError, passwordError, hashPassword, verifyPassword,
  Guard, Sessions, tokenOf, cookieFor, clearCookie,
};
