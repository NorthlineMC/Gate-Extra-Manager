import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface AtomicWriteOptions {
  /** POSIX file permissions mode (e.g. 0o600 for files containing credentials/tokens). */
  mode?: number;
}

/**
 * Atomically writes `content` to `filePath` using a unique sibling temporary file + `fs.rename()`.
 * Handles `EXDEV` (cross-device bind mounts in containers) and Windows file-lock fallbacks cleanly,
 * and enforces explicit POSIX `mode` via `chmod` so restrictive permissions (e.g. `0o600`) hold
 * regardless of pre-existing file permissions or umask.
 */
export async function atomicWriteFile(
  filePath: string,
  content: string | Buffer,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });

  const suffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  const tmpPath = `${filePath}.${suffix}.tmp`;

  try {
    if (typeof content === 'string') {
      await fs.writeFile(tmpPath, content, {
        encoding: 'utf8',
        ...(options.mode !== undefined ? { mode: options.mode } : {}),
      });
    } else {
      await fs.writeFile(tmpPath, content, {
        ...(options.mode !== undefined ? { mode: options.mode } : {}),
      });
    }

    if (process.platform !== 'win32' && options.mode !== undefined) {
      await fs.chmod(tmpPath, options.mode);
    }

    try {
      await fs.rename(tmpPath, filePath);
    } catch (renameErr) {
      const code = (renameErr as NodeJS.ErrnoException)?.code;
      // Fallback for cross-device bind mounts (EXDEV) or Windows open-handle locks (EPERM/EBUSY/EACCES)
      if (
        code === 'EXDEV' ||
        code === 'EPERM' ||
        code === 'EBUSY' ||
        code === 'EACCES' ||
        process.platform === 'win32'
      ) {
        if (typeof content === 'string') {
          await fs.writeFile(filePath, content, {
            encoding: 'utf8',
            ...(options.mode !== undefined ? { mode: options.mode } : {}),
          });
        } else {
          await fs.writeFile(filePath, content, {
            ...(options.mode !== undefined ? { mode: options.mode } : {}),
          });
        }
        if (process.platform !== 'win32' && options.mode !== undefined) {
          await fs.chmod(filePath, options.mode);
        }
        await fs.unlink(tmpPath).catch(() => undefined);
      } else {
        throw renameErr;
      }
    }
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}
