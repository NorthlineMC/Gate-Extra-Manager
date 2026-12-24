import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  ERROR_CODES,
  type BinaryInfo,
  type InstallBinaryResponse,
} from '@gate-manager/shared';
import { AppError } from '../utils/errors.js';

const execFileAsync = promisify(execFile);

export function mapNodePlatformToGoOs(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'darwin';
  return 'linux';
}

export function mapNodeArchToGoArch(arch: string = process.arch): string {
  if (arch === 'x64') return 'amd64';
  if (arch === 'arm64') return 'arm64';
  if (arch === 'ia32') return '386';
  return arch;
}

export function gateExecutableName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'gate.exe' : 'gate';
}

export function gateExtraExecutableName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'gate-extra.exe' : 'gate-extra';
}

async function fileExists(p: string): Promise<boolean> {
  try {
    const stat = await fs.stat(p);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function ensureExecutableOnPosix(filePath: string): Promise<void> {
  if (process.platform === 'win32') return;
  try {
    const st = await fs.stat(filePath);
    if ((st.mode & 0o111) === 0) {
      await fs.chmod(filePath, 0o755);
    }
  } catch {
    // Non-fatal: may be read-only or owned by another user; probeBinaryVersion will report accurately.
  }
}

export async function probeBinaryVersion(
  binaryPath: string,
): Promise<{ ok: boolean; version: string; error: string }> {
  await ensureExecutableOnPosix(binaryPath);
  try {
    const { stdout, stderr } = await execFileAsync(binaryPath, ['--version'], {
      timeout: 5000,
      windowsHide: true,
    });
    const combined = `${stdout}\n${stderr}`.trim();
    const match = /v?\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?/.exec(combined);
    const version = match ? (match[0].startsWith('v') ? match[0] : `v${match[0]}`) : combined || 'unknown';
    return { ok: true, version, error: '' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, version: '', error: msg };
  }
}

async function findInPath(exeName: string): Promise<string | null> {
  const pathEnv = process.env.PATH || process.env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, exeName);
    if (await fileExists(candidate)) {
      return candidate;
    }
  }
  return null;
}

export async function detectGateBinary(options: {
  customPath?: string;
  binDir?: string;
  workingDir?: string;
} = {}): Promise<BinaryInfo> {
  const osName = mapNodePlatformToGoOs();
  const archName = mapNodeArchToGoArch();
  const exeName = gateExecutableName();

  const candidates: string[] = [];

  if (options.customPath && options.customPath.trim()) {
    const raw = options.customPath.trim();
    candidates.push(raw);
    if (process.platform === 'win32' && !raw.toLowerCase().endsWith('.exe')) {
      candidates.push(`${raw}.exe`);
    }
  } else {
    if (options.binDir) {
      candidates.push(path.join(options.binDir, exeName));
    }
    if (options.workingDir) {
      candidates.push(path.join(options.workingDir, 'bin', exeName));
      candidates.push(path.join(options.workingDir, exeName));
    }
    const fromPath = await findInPath(exeName);
    if (fromPath) {
      candidates.push(fromPath);
    }
  }

  let lastError = 'Gate binary not found in configured path, local data/bin, or $PATH.';

  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (!(await fileExists(resolved))) {
      if (options.customPath) {
        lastError = `File does not exist at "${resolved}"`;
      }
      continue;
    }
    const probe = await probeBinaryVersion(resolved);
    if (probe.ok) {
      return {
        found: true,
        path: resolved.replace(/\\/g, '/'),
        version: probe.version,
        os: osName,
        arch: archName,
        error: '',
      };
    }
    lastError = `Found file at "${resolved}", but failed to run --version: ${probe.error}`;
  }

  return {
    found: false,
    path: null,
    version: null,
    os: osName,
    arch: archName,
    error: lastError,
  };
}

export async function detectGateExtraBinary(binDir: string): Promise<BinaryInfo> {
  const osName = mapNodePlatformToGoOs();
  const archName = mapNodeArchToGoArch();
  const candidate = path.resolve(path.join(binDir, gateExtraExecutableName()));

  if (!(await fileExists(candidate))) {
    return {
      found: false,
      path: null,
      version: null,
      os: osName,
      arch: archName,
      error: `Gate Extra binary not found at "${candidate}"`,
    };
  }

  const probe = await probeBinaryVersion(candidate);
  if (probe.ok) {
    return {
      found: true,
      path: candidate.replace(/\\/g, '/'),
      version: probe.version,
      os: osName,
      arch: archName,
      error: '',
    };
  }

  return {
    found: false,
    path: null,
    version: null,
    os: osName,
    arch: archName,
    error: `Found Gate Extra binary at "${candidate}", but failed to run --version: ${probe.error}`,
  };
}

interface GithubReleaseAsset {
  name: string;
  browser_download_url: string;
}

interface GithubRelease {
  tag_name: string;
  assets: GithubReleaseAsset[];
}

export async function installGateBinary(options: {
  version?: string;
  binDir: string;
}): Promise<InstallBinaryResponse> {
  const osName = mapNodePlatformToGoOs();
  const archName = mapNodeArchToGoArch();
  const ext = osName === 'windows' ? '.exe' : '';
  const requestedVersion = options.version?.trim() || 'latest';

  const releaseUrl =
    requestedVersion === 'latest'
      ? 'https://api.github.com/repos/minekube/gate/releases/latest'
      : `https://api.github.com/repos/minekube/gate/releases/tags/${encodeURIComponent(
          requestedVersion.startsWith('v') ? requestedVersion : `v${requestedVersion}`,
        )}`;

  let releaseRes: Response;
  try {
    releaseRes = await fetch(releaseUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Gate-Manager/1.0',
      },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new AppError(
      503,
      ERROR_CODES.GATE_UNAVAILABLE,
      `Failed to contact GitHub Releases API: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!releaseRes.ok) {
    throw new AppError(
      503,
      ERROR_CODES.GATE_UNAVAILABLE,
      `GitHub Releases API returned HTTP ${releaseRes.status} for "${requestedVersion}".`,
    );
  }

  const release = (await releaseRes.json()) as GithubRelease;
  const tag = release.tag_name;
  const strippedVersion = tag.replace(/^v/, '');
  const expectedAssetName = `gate_${strippedVersion}_${osName}_${archName}${ext}`;

  const binaryAsset =
    release.assets.find((a) => a.name === expectedAssetName) ??
    release.assets.find(
      (a) =>
        a.name.includes(`_${osName}_${archName}`) &&
        (ext ? a.name.endsWith(ext) : !a.name.endsWith('.exe') && !a.name.endsWith('.txt')),
    );

  if (!binaryAsset) {
    throw new AppError(
      404,
      ERROR_CODES.NOT_FOUND,
      `No prebuilt Gate binary asset found for ${osName}/${archName} in release ${tag}.`,
    );
  }

  const checksumAsset = release.assets.find((a) => a.name === 'checksums.txt');

  const [binRes, checksumText] = await Promise.all([
    fetch(binaryAsset.browser_download_url, {
      headers: { 'User-Agent': 'Gate-Manager/1.0' },
      signal: AbortSignal.timeout(120000),
    }),
    checksumAsset
      ? fetch(checksumAsset.browser_download_url, {
          headers: { 'User-Agent': 'Gate-Manager/1.0' },
          signal: AbortSignal.timeout(15000),
        }).then((r) => (r.ok ? r.text() : ''))
      : Promise.resolve(''),
  ]);

  if (!binRes.ok) {
    throw new AppError(
      503,
      ERROR_CODES.GATE_UNAVAILABLE,
      `Failed to download Gate binary (${binaryAsset.name}): HTTP ${binRes.status}`,
    );
  }

  const binBytes = Buffer.from(await binRes.arrayBuffer());
  const actualSha = crypto.createHash('sha256').update(binBytes).digest('hex').toLowerCase();

  let sha256Verified = false;
  if (checksumText) {
    const matchedLine = checksumText.split(/\r?\n/).find((l) => {
      const parts = l.trim().split(/\s+/);
      if (parts.length < 2) return false;
      const fileName = parts[1].replace(/^\*/, '');
      return fileName === binaryAsset.name;
    });
    if (matchedLine) {
      const expectedSha = matchedLine.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
      if (/^[a-f0-9]{64}$/.test(expectedSha)) {
        if (expectedSha !== actualSha) {
          throw new AppError(
            500,
            ERROR_CODES.INTERNAL_ERROR,
            `SHA-256 verification failed for ${binaryAsset.name}: expected ${expectedSha}, got ${actualSha}.`,
          );
        }
        sha256Verified = true;
      }
    }
  }

  await fs.mkdir(options.binDir, { recursive: true });
  const targetPath = path.join(options.binDir, gateExecutableName());
  const tmpPath = `${targetPath}.download.${Date.now()}`;
  await fs.writeFile(tmpPath, binBytes);
  if (process.platform !== 'win32') {
    await fs.chmod(tmpPath, 0o755);
  }
  try {
    await fs.rename(tmpPath, targetPath);
  } catch {
    await fs.copyFile(tmpPath, targetPath);
    await fs.unlink(tmpPath).catch(() => undefined);
  }

  return {
    installed: true,
    path: targetPath.replace(/\\/g, '/'),
    version: tag,
    sha256Verified,
  };
}
