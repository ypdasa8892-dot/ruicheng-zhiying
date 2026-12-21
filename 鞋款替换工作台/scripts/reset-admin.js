import { openDb, createStore, hashPassword, ensureAdmin } from '../server/db.js';
import { paths, ensurePaths } from '../server/config.js';
import { nowIso } from '../server/util.js';

ensurePaths();
const db = openDb(paths.db);
const store = createStore(db);

const args = process.argv.slice(2);
const username = args[0] || 'admin';
const password = args[1] || `admin${Math.floor(1000 + Math.random() * 9000)}`;

const found = store.get('SELECT * FROM users WHERE username = ?', username);
if (found) {
  const { hash, salt } = hashPassword(password);
  store.run('UPDATE users SET pass_hash = ?, pass_salt = ?, is_admin = 1 WHERE id = ?', hash, salt, found.id);
  store.run('DELETE FROM sessions WHERE user_id = ?', found.id);
  console.log(`已重置 ${username} 的密码：${password}`);
} else {
  const r = ensureAdmin(store, username, password);
  console.log(r.created ? `已创建管理员 ${username} / ${password}` : `用户 ${username} 已存在`);
}
store.run('INSERT INTO events(level,scope,message,data,created_at) VALUES(?,?,?,?,?)', 'warn', 'system', `管理员口令被重置：${username}`, '{}', nowIso());
