/**
 * 将 v1 服务器的 data 迁移到 v2 的 DATA_DIR。
 * 先停止服务并备份目标 data，再执行：
 *   node scripts/migrate-v1.js /opt/ruicheng-v1/data ./data
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../server/db.js';

const [sourceArg, targetArg = process.env.DATA_DIR || 'data'] = process.argv.slice(2);
if (!sourceArg) throw new Error('用法：node scripts/migrate-v1.js <v1-data目录> [v2-data目录]');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.resolve(root, sourceArg);
const target = path.resolve(root, targetArg);
const sourceDb = path.join(source, 'studio.db');
if (!fs.existsSync(sourceDb)) throw new Error(`找不到 v1 数据库：${sourceDb}`);
fs.mkdirSync(target, { recursive: true });
const backup = `${target}.before-v1-${new Date().toISOString().replace(/[:.]/g, '-')}`;
if (fs.existsSync(target)) await fsp.cp(target, backup, { recursive: true });
await fsp.cp(sourceDb, path.join(target, 'studio.db'), { force: true });
const sourceUploads = path.join(source, 'uploads');
if (fs.existsSync(sourceUploads)) await fsp.cp(sourceUploads, path.join(target, 'uploads'), { recursive: true, force: true });

// openDb 执行 v2 schema/兼容列和旧角度、颜色版本升级。
const db = openDb(path.join(target, 'studio.db'));
db.close();
console.log(`迁移完成：${source} -> ${target}`);
console.log(`迁移前备份：${backup}`);
console.log('v2 已执行表结构升级；请登录后核对 SKU、参考图库和项目，再恢复队列。');
