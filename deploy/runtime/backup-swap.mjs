import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return Boolean(relative) && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative);
}

async function exists(file) {
  try { await stat(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function journalPath(dataDir) {
  return path.join(dataDir, 'backup', 'swap-journal.json');
}

function validate(dataDir, journal) {
  const root = path.resolve(dataDir);
  if (!journal || journal.version !== 1 || !isWithin(path.join(root, 'd1'), path.resolve(journal.dbPath ?? '')) ||
      !isWithin(path.join(root, 'backup', 'rollback'), path.resolve(journal.rollbackDir ?? '')) ||
      path.dirname(path.resolve(journal.replacement ?? '')) !== path.dirname(path.resolve(journal.dbPath ?? '')) ||
      !path.basename(journal.replacement ?? '').startsWith(`${path.basename(journal.dbPath ?? '')}.`)) {
    throw new Error('数据库恢复日志无效');
  }
}

export async function beginDatabaseSwap(dataDir, dbPath, replacement, rollbackDir) {
  const journal = { version: 1, dbPath: path.resolve(dbPath), replacement: path.resolve(replacement), rollbackDir: path.resolve(rollbackDir) };
  validate(dataDir, journal);
  const file = journalPath(dataDir);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(journal), { mode: 0o600, flag: 'wx' });
  try { await rename(temporary, file); } catch (error) { await unlink(temporary).catch(() => {}); throw error; }
}

export async function finishDatabaseSwap(dataDir) {
  await unlink(journalPath(dataDir));
}

export async function recoverInterruptedSwap(dataDir) {
  const file = journalPath(dataDir);
  let journal;
  try { journal = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return false; throw new Error('无法读取数据库恢复日志'); }
  validate(dataDir, journal);
  await mkdir(journal.rollbackDir, { recursive: true, mode: 0o700 });
  const originalMoved = await exists(path.join(journal.rollbackDir, 'original.sqlite'));
  for (const suffix of ['', '-wal', '-shm']) {
    const source = path.join(journal.rollbackDir, `original.sqlite${suffix}`);
    const destination = `${journal.dbPath}${suffix}`;
    if (!(await exists(source))) {
      if (originalMoved && suffix && await exists(destination)) {
        await rename(destination, path.join(journal.rollbackDir, `interrupted-${randomUUID()}.sqlite${suffix}`));
      }
      continue;
    }
    if (await exists(destination)) await rename(destination, path.join(journal.rollbackDir, `interrupted-${randomUUID()}.sqlite${suffix}`));
    await rename(source, destination);
  }
  if (!(await exists(journal.dbPath))) throw new Error('无法找到可恢复的原数据库');
  if (await exists(journal.replacement)) await rename(journal.replacement, path.join(journal.rollbackDir, `unused-${randomUUID()}.sqlite`));
  await unlink(file);
  return true;
}
