import crypto from 'node:crypto';
import path from 'node:path';
import { nowIso, newId, unauthorized, bad, MIME } from './util.js';
import { hashPassword, verifyPassword } from './db.js';

const COOKIE = 'sid';

export function createAuth(store, config) {
  function publicUser(u) {
    if (!u) return null;
    return { id: u.id, username: u.username, name: u.name, isAdmin: !!u.is_admin, createdAt: u.created_at, lastLoginAt: u.last_login_at };
  }

  function userFromReq(req) {
    const raw = req.headers.cookie || '';
    const m = /(?:^|;\s*)sid=([^;]+)/.exec(raw);
    if (!m) return null;
    const token = decodeURIComponent(m[1]);
    const row = store.get(
      `SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
      token,
    );
    if (!row) return null;
    if (new Date(row.expires_at).getTime() < Date.now()) {
      store.run('DELETE FROM sessions WHERE token = ?', token);
      return null;
    }
    return row;
  }

  function createSession(userId) {
    const token = crypto.randomBytes(24).toString('base64url');
    const expires = new Date(Date.now() + config.sessionDays * 86400000).toISOString();
    store.run(
      'INSERT INTO sessions(token,user_id,created_at,expires_at) VALUES(?,?,?,?)',
      token,
      userId,
      nowIso(),
      expires,
    );
    store.run('UPDATE users SET last_login_at = ? WHERE id = ?', nowIso(), userId);
    return { token, expires };
  }

  function login(username, password) {
    const u = store.get('SELECT * FROM users WHERE username = ?', String(username || '').trim());
    if (!u) throw bad('账号或密码不正确');
    if (!verifyPassword(password, u.pass_hash, u.pass_salt)) throw bad('账号或密码不正确');
    return { user: publicUser(u), ...createSession(u.id) };
  }

  function register({ username, password, name }) {
    const uname = String(username || '').trim();
    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(uname)) throw bad('账号需为 3-32 位字母、数字、下划线或点');
    if (String(password || '').length < 6) throw bad('密码至少 6 位');
    if (store.get('SELECT id FROM users WHERE username = ?', uname)) throw bad('该账号已存在');
    const { hash, salt } = hashPassword(password);
    const id = newId('u');
    store.run(
      'INSERT INTO users(id,username,name,pass_hash,pass_salt,is_admin,created_at) VALUES(?,?,?,?,?,?,?)',
      id,
      uname,
      String(name || uname).slice(0, 40),
      hash,
      salt,
      0,
      nowIso(),
    );
    const u = store.get('SELECT * FROM users WHERE id = ?', id);
    return { user: publicUser(u), ...createSession(id) };
  }

  function changePassword(userId, oldPass, newPass) {
    const u = store.get('SELECT * FROM users WHERE id = ?', userId);
    if (!u) throw unauthorized();
    if (!verifyPassword(oldPass, u.pass_hash, u.pass_salt)) throw bad('原密码不正确');
    if (String(newPass || '').length < 6) throw bad('新密码至少 6 位');
    const { hash, salt } = hashPassword(newPass);
    store.run('UPDATE users SET pass_hash = ?, pass_salt = ? WHERE id = ?', hash, salt, userId);
    return true;
  }

  function require(req) {
    const u = userFromReq(req);
    if (!u) throw unauthorized();
    return u;
  }

  function logout(req) {
    const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '');
    if (m) store.run('DELETE FROM sessions WHERE token = ?', decodeURIComponent(m[1]));
  }

  return { publicUser, userFromReq, require, login, register, changePassword, logout, COOKIE, createSession };
}

export { COOKIE };
export { MIME };
