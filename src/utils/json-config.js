/**
 * JSON config helpers for the user-owned files the installer edits
 * (.mcp.json, .claude/settings.json).
 * Single Responsibility: read, validate and atomically write those files.
 *
 * These files belong to the user, so the installer must (1) find out that
 * one is unusable BEFORE it changes anything else in the project, and
 * (2) publish complete JSON with a rename after writing the temporary file.
 */

const fs = require('fs');
const fsPromises = fs.promises;
const path = require('path');
const { randomUUID } = require('node:crypto');

const UTF8_BOM = '\uFEFF';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Read and validate a JSON object config file.
 * A UTF-8 byte-order mark (written by some Windows editors) is tolerated.
 *
 * @param {string} filePath - Absolute path of the file.
 * @param {Object} options
 * @param {string} options.label - Project-relative name used in messages.
 * @param {string} [options.objectKey] - Top-level key that, when present,
 *   must hold an object (the installer adds an entry under it).
 * @returns {Promise<{exists: boolean, data: Object}>}
 * @throws {Error} When the file is not valid JSON or has the wrong shape.
 */
async function readJsonConfig(filePath, { label, objectKey } = {}) {
  let content;
  try {
    content = await fsPromises.readFile(filePath, 'utf-8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const entry = await fsPromises.lstat(filePath).catch((statError) => {
      if (statError.code !== 'ENOENT') throw statError;
    });
    if (entry?.isSymbolicLink()) {
      try {
        await resolveConfigTarget(filePath);
      } catch (targetError) {
        if (targetError.code !== 'ENOENT') throw targetError;
        throw new Error(
          `Invalid ${label ?? filePath}: symbolic link target directory does not exist. Create it or fix the link, then re-run the installer — nothing has been changed.`,
          { cause: targetError }
        );
      }
    }
    return { exists: false, data: {} };
  }
  if (content.startsWith(UTF8_BOM)) content = content.slice(1);

  let data;
  try {
    data = JSON.parse(content);
  } catch (error) {
    throw new Error(
      `Invalid JSON in ${label}: ${error.message}. Fix or remove the file, then re-run the installer — nothing has been changed.`
    );
  }
  if (!isPlainObject(data)) {
    throw new Error(
      `Invalid ${label}: expected a JSON object at the top level. Fix the file, then re-run the installer — nothing has been changed.`
    );
  }
  if (objectKey && data[objectKey] != null && !isPlainObject(data[objectKey])) {
    throw new Error(
      `Invalid ${label}: "${objectKey}" must be an object. Fix the file, then re-run the installer — nothing has been changed.`
    );
  }
  return { exists: true, data };
}

/**
 * Write a JSON object to a temporary file, then replace the config with a
 * same-directory rename. If writing stops before the rename, the previous
 * config stays in place. A symlinked config keeps its link and updates the target.
 * @param {string} filePath - Absolute path of the file.
 * @param {Object} data - JSON-serialisable object.
 * @returns {Promise<void>}
 */
async function writeJsonConfigAtomic(filePath, data) {
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
  const { target, mode } = await resolveConfigTarget(filePath);
  const tmpPath = path.join(path.dirname(target), `.awos-${randomUUID()}.tmp`);
  const file = await fsPromises.open(tmpPath, 'wx', 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(data, null, 2) + '\n', 'utf-8');
      await file.chmod(mode);
    } finally {
      await file.close();
    }
    await fsPromises.rename(tmpPath, target);
  } finally {
    await fsPromises.rm(tmpPath, { force: true });
  }
}

async function resolveConfigTarget(filePath) {
  const seen = new Set();
  let target = filePath;
  while (true) {
    const directory = await fsPromises.realpath(path.dirname(target));
    target = path.join(directory, path.basename(target));
    if (seen.has(target)) {
      throw new Error(`Cannot write config through a symbolic link cycle: ${filePath}`);
    }
    seen.add(target);
    let info;
    try {
      info = await fsPromises.lstat(target);
    } catch (error) {
      if (error.code === 'ENOENT') return { target, mode: 0o666 & ~process.umask() };
      throw error;
    }
    if (!info.isSymbolicLink()) return { target, mode: info.mode & 0o777 };
    const link = await fsPromises.readlink(target);
    target = path.isAbsolute(link) ? link : `${directory}${path.sep}${link}`;
  }
}

module.exports = { readJsonConfig, writeJsonConfigAtomic };
