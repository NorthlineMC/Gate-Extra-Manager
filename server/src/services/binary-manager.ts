import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  ERROR_CODES,
  type BinaryInfo,
  type BuildEnvironmentInfo,
  type InstallBinaryResponse,
  type KernelInventoryResponse,
  type ProxyKernelType,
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
  dataDir?: string;
  buildFromSource?: boolean;
  forceRebuild?: boolean;
  targetOs?: string;
  targetArch?: string;
  onLog?: (message: string) => void;
}): Promise<InstallBinaryResponse> {
  const osName = options.targetOs || mapNodePlatformToGoOs();
  const archName = options.targetArch || mapNodeArchToGoArch();
  const ext = osName === 'windows' ? '.exe' : '';
  const dataDir = options.dataDir ?? path.dirname(options.binDir);
  const requestedVersion = options.version?.trim() || 'latest';

  if (options.buildFromSource) {
    return buildGoRepoBinary({
      kernel: 'official',
      repoUrl: process.env.GATE_OFFICIAL_REPO_URL || 'https://github.com/minekube/gate.git',
      branch: requestedVersion !== 'latest' ? requestedVersion : 'master',
      srcSubdir: 'gate',
      executableName: osName === 'windows' ? 'gate.exe' : 'gate',
      versionPrefix: 'gate',
      binDir: options.binDir,
      dataDir,
      targetOs: osName,
      targetArch: archName,
      onLog: options.onLog,
    });
  }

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
  const targetPath = path.join(options.binDir, osName === 'windows' ? 'gate.exe' : 'gate');
  const tmpPath = `${targetPath}.download.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  await fs.writeFile(tmpPath, binBytes);
  if (process.platform !== 'win32') {
    await fs.chmod(tmpPath, 0o755);
  }
  try {
    await fs.rename(tmpPath, targetPath);
  } catch {
    await fs.copyFile(tmpPath, targetPath);
    if (process.platform !== 'win32') {
      await fs.chmod(targetPath, 0o755);
    }
    await fs.unlink(tmpPath).catch(() => undefined);
  }

  return {
    installed: true,
    path: targetPath.replace(/\\/g, '/'),
    version: tag,
    sha256Verified,
    kernel: 'official',
    method: 'release_download',
    os: osName,
    arch: archName,
  };
}

async function findExecutable(name: string, extraCandidates: string[] = []): Promise<string | null> {
  const exeName = process.platform === 'win32' && !name.toLowerCase().endsWith('.exe') ? `${name}.exe` : name;
  for (const candidate of extraCandidates) {
    if (candidate && (await fileExists(candidate))) {
      return path.resolve(candidate);
    }
  }
  const fromPath = await findInPath(exeName);
  if (fromPath) return path.resolve(fromPath);
  return null;
}

export async function detectBuildEnvironment(dataDir: string): Promise<BuildEnvironmentInfo> {
  const osName = mapNodePlatformToGoOs();
  const archName = mapNodeArchToGoArch();
  const goExe = process.platform === 'win32' ? 'go.exe' : 'go';
  const goPath = await findExecutable('go', [
    path.join(dataDir, 'tools', 'go', 'bin', goExe),
    ...(process.platform === 'win32'
      ? ['C:\\Program Files\\Go\\bin\\go.exe']
      : ['/usr/local/go/bin/go', '/usr/bin/go', '/usr/local/bin/go', '/opt/go/bin/go']),
  ]);
  let goVersion: string | null = null;
  if (goPath) {
    try {
      const { stdout } = await execFileAsync(goPath, ['version'], {
        timeout: 5000,
        windowsHide: true,
      });
      const match = /go\d+\.\d+(?:\.\d+)?/.exec(stdout);
      goVersion = match ? match[0] : stdout.trim();
    } catch {
      goVersion = null;
    }
  }
  const gitPath = await findExecutable('git');
  return {
    os: osName,
    arch: archName,
    goFound: Boolean(goPath),
    goVersion,
    goPath: goPath ? goPath.replace(/\\/g, '/') : null,
    gitFound: Boolean(gitPath),
    gitPath: gitPath ? gitPath.replace(/\\/g, '/') : null,
  };
}

function normalizePathForCompare(p: string | null | undefined): string {
  if (!p) return '';
  const resolved = path.resolve(p).replace(/\\/g, '/');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

const LATEST_RELEASE_CACHE_TTL_MS = 5 * 60 * 1000;
const latestReleaseCache = new Map<string, { tag: string | null; expiresAt: number }>();

async function fetchLatestReleaseTag(repo: string): Promise<string | null> {
  if (process.env.VITEST || process.env.GATE_MANAGER_DISABLE_SOURCE_BUILD === '1') {
    return null;
  }
  const now = Date.now();
  const cached = latestReleaseCache.get(repo);
  if (cached && cached.expiresAt > now) {
    return cached.tag;
  }
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Gate-Extra-Manager/1.0',
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      latestReleaseCache.set(repo, { tag: null, expiresAt: now + 60_000 });
      return null;
    }
    const data = (await res.json()) as { tag_name?: string };
    const tag =
      typeof data.tag_name === 'string' && data.tag_name.trim() ? data.tag_name.trim() : null;
    latestReleaseCache.set(repo, { tag, expiresAt: now + LATEST_RELEASE_CACHE_TTL_MS });
    return tag;
  } catch {
    latestReleaseCache.set(repo, { tag: null, expiresAt: now + 60_000 });
    return null;
  }
}

function isVersionDifferent(installed: string | null, latest: string | null): boolean {
  if (!installed || !latest) return false;
  const norm = (v: string) => v.trim().replace(/^v/i, '').toLowerCase();
  return norm(installed) !== norm(latest);
}

export async function getKernelInventory(options: {
  binDir: string;
  dataDir: string;
  activeBinaryPath?: string;
}): Promise<KernelInventoryResponse> {
  const osName = mapNodePlatformToGoOs();
  const archName = mapNodeArchToGoArch();
  const officialPath = path.resolve(path.join(options.binDir, gateExecutableName()));

  const [extraInfo, officialInfo, buildEnv, extraLatest, officialLatest] = await Promise.all([
    detectGateExtraBinary(options.binDir),
    detectGateBinary({ customPath: officialPath }),
    detectBuildEnvironment(options.dataDir),
    fetchLatestReleaseTag('NorthlineMC/Gate-Extra'),
    fetchLatestReleaseTag('minekube/gate'),
  ]);

  const activeNorm = normalizePathForCompare(options.activeBinaryPath);
  const extraNorm = normalizePathForCompare(extraInfo.path);
  const officialNorm = normalizePathForCompare(officialInfo.path);

  const extraActive = Boolean(extraInfo.found && activeNorm && activeNorm === extraNorm);
  const officialActive = Boolean(officialInfo.found && activeNorm && activeNorm === officialNorm);

  let activeKernel: ProxyKernelType | 'custom' | 'none' = 'none';
  if (extraActive) {
    activeKernel = 'gate_extra';
  } else if (officialActive) {
    activeKernel = 'official';
  } else if (options.activeBinaryPath && options.activeBinaryPath.trim()) {
    activeKernel = 'custom';
  }

  return {
    activeKernel,
    activeBinaryPath: (options.activeBinaryPath || '').replace(/\\/g, '/'),
    kernels: {
      gateExtra: {
        kernel: 'gate_extra',
        installed: extraInfo.found,
        active: extraActive,
        path: extraInfo.path,
        version: extraInfo.version,
        latestVersion: extraLatest,
        updateAvailable: extraInfo.found && isVersionDifferent(extraInfo.version, extraLatest),
        os: osName,
        arch: archName,
        error: extraInfo.error,
      },
      official: {
        kernel: 'official',
        installed: officialInfo.found,
        active: officialActive,
        path: officialInfo.path,
        version: officialInfo.version,
        latestVersion: officialLatest,
        updateAvailable:
          officialInfo.found && isVersionDifferent(officialInfo.version, officialLatest),
        os: osName,
        arch: archName,
        error: officialInfo.error,
      },
    },
    buildEnv,
  };
}

interface GoDlFile {
  filename: string;
  os: string;
  arch: string;
  kind: string;
  sha256: string;
}

interface GoDlRelease {
  version: string;
  stable: boolean;
  files: GoDlFile[];
}

async function extractArchive(archivePath: string, destDir: string): Promise<void> {
  await fs.mkdir(destDir, { recursive: true });
  const lower = archivePath.toLowerCase();
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    await execFileAsync('tar', ['-xzf', archivePath, '-C', destDir], {
      timeout: 180000,
      windowsHide: true,
    });
    return;
  }
  if (lower.endsWith('.zip')) {
    if (process.platform === 'win32') {
      try {
        await execFileAsync('tar', ['-xf', archivePath, '-C', destDir], {
          timeout: 180000,
          windowsHide: true,
        });
        return;
      } catch {
        await execFileAsync(
          'powershell.exe',
          [
            '-NoProfile',
            '-Command',
            `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
          ],
          { timeout: 300000, windowsHide: true },
        );
        return;
      }
    }
    await execFileAsync('unzip', ['-q', '-o', archivePath, '-d', destDir], {
      timeout: 180000,
      windowsHide: true,
    });
    return;
  }
  throw new Error(`Unsupported archive format: ${archivePath}`);
}

/**
 * Downloads a temporary Go toolchain into `<tempDir>/go` when the host has no Go installed.
 * Verifies SHA-256 against the official Go release manifest and deletes the archive after extraction.
 */
async function installTempGoToolchain(
  tempDir: string,
  log: (msg: string) => void,
): Promise<{ goPath: string; goRoot: string; goVersion: string }> {
  const hostOs = mapNodePlatformToGoOs();
  const hostArch = mapNodeArchToGoArch();
  const expectedExt = hostOs === 'windows' ? '.zip' : '.tar.gz';

  const manifestEndpoints = [
    { api: 'https://go.dev/dl/?mode=json', dlBase: 'https://go.dev/dl/' },
    { api: 'https://golang.google.cn/dl/?mode=json', dlBase: 'https://golang.google.cn/dl/' },
  ];

  let chosenFile: GoDlFile | null = null;
  let chosenVersion = '';
  let chosenDlBase = 'https://go.dev/dl/';
  let lastErr = '';

  for (const endpoint of manifestEndpoints) {
    try {
      const res = await fetch(endpoint.api, {
        headers: { 'User-Agent': 'Gate-Extra-Manager/1.0' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        lastErr = `HTTP ${res.status} from ${endpoint.api}`;
        continue;
      }
      const releases = (await res.json()) as GoDlRelease[];
      for (const rel of releases) {
        if (!rel.stable) continue;
        const file = rel.files.find(
          (f) =>
            f.kind === 'archive' &&
            f.os === hostOs &&
            f.arch === hostArch &&
            f.filename.endsWith(expectedExt),
        );
        if (file) {
          chosenFile = file;
          chosenVersion = rel.version;
          chosenDlBase = endpoint.dlBase;
          break;
        }
      }
      if (chosenFile) break;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  if (!chosenFile) {
    throw new AppError(
      503,
      ERROR_CODES.GATE_UNAVAILABLE,
      `未检测到本机 Go 环境，且自动获取临时 Go 工具链失败（${hostOs}/${hostArch}）：${lastErr || 'no matching archive'}`,
    );
  }

  const archiveUrl = `${chosenDlBase}${chosenFile.filename}`;
  const archivePath = path.join(tempDir, chosenFile.filename);
  log(
    `Host Go not found; downloading temporary ${chosenVersion} (${chosenFile.filename}) into data/temp...`,
  );

  const dlRes = await fetch(archiveUrl, {
    headers: { 'User-Agent': 'Gate-Extra-Manager/1.0' },
    signal: AbortSignal.timeout(300000),
  });
  if (!dlRes.ok) {
    throw new AppError(
      503,
      ERROR_CODES.GATE_UNAVAILABLE,
      `下载临时 Go 工具链失败（${archiveUrl}）：HTTP ${dlRes.status}`,
    );
  }

  const archiveBytes = Buffer.from(await dlRes.arrayBuffer());
  if (chosenFile.sha256) {
    const actualSha = crypto.createHash('sha256').update(archiveBytes).digest('hex').toLowerCase();
    if (actualSha !== chosenFile.sha256.toLowerCase()) {
      throw new AppError(
        500,
        ERROR_CODES.INTERNAL_ERROR,
        `临时 Go 工具链 SHA-256 校验失败：expected ${chosenFile.sha256}, got ${actualSha}`,
      );
    }
  }

  await fs.writeFile(archivePath, archiveBytes);
  log(`Extracting temporary ${chosenVersion} toolchain...`);
  await extractArchive(archivePath, tempDir);
  await fs.unlink(archivePath).catch(() => undefined);

  const goRoot = path.join(tempDir, 'go');
  const goExe = hostOs === 'windows' ? 'go.exe' : 'go';
  const goPath = path.join(goRoot, 'bin', goExe);
  if (!(await fileExists(goPath))) {
    throw new AppError(
      500,
      ERROR_CODES.INTERNAL_ERROR,
      `临时 Go 工具链解压后未找到可执行文件：${goPath}`,
    );
  }
  await ensureExecutableOnPosix(goPath);
  return { goPath, goRoot, goVersion: chosenVersion };
}

/**
 * Acquires repository source code into `<srcDir>` (inside `data/temp`):
 * uses `git clone --depth 1` when Git is installed, or falls back to downloading
 * the GitHub source archive when Git is unavailable.
 */
async function acquireRepoSourceToTemp(options: {
  repoUrl: string;
  branch: string;
  srcDir: string;
  tempDir: string;
  gitPath: string | null;
  log: (msg: string) => void;
}): Promise<{ shortSha: string }> {
  const { repoUrl, branch, srcDir, tempDir, gitPath, log } = options;

  if (gitPath) {
    log(`Cloning ${repoUrl} (${branch}) into temporary workspace...`);
    try {
      await execFileAsync(
        gitPath,
        ['clone', '--depth', '1', '--branch', branch, repoUrl, srcDir],
        {
          timeout: 240000,
          windowsHide: true,
        },
      );
      let shortSha = 'dev';
      try {
        const { stdout } = await execFileAsync(gitPath, ['rev-parse', '--short', 'HEAD'], {
          cwd: srcDir,
          timeout: 10000,
          windowsHide: true,
        });
        shortSha = stdout.trim() || 'dev';
      } catch {
        // non-fatal
      }
      return { shortSha };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new AppError(
        503,
        ERROR_CODES.GATE_UNAVAILABLE,
        `拉取源码仓库失败（${repoUrl}）：${detail}`,
      );
    }
  }

  // Fallback without git: download GitHub tarball/zip archive
  const ghMatch = /github\.com[/:]([^/]+)\/([^/.]+)(?:\.git)?$/i.exec(repoUrl.trim());
  if (!ghMatch) {
    throw new AppError(
      404,
      ERROR_CODES.BINARY_NOT_FOUND,
      `未检测到 Git 且仓库地址不支持归档下载（${repoUrl}）。请安装 Git 后重试。`,
    );
  }

  const owner = ghMatch[1];
  const repo = ghMatch[2];
  const archiveExt = process.platform === 'win32' ? 'zip' : 'tar.gz';
  const archiveUrl = `https://github.com/${owner}/${repo}/archive/refs/heads/${encodeURIComponent(branch)}.${archiveExt}`;
  const archivePath = path.join(tempDir, `source.${archiveExt}`);
  const extractParent = path.join(tempDir, 'src-extract');

  log(`Git not found; downloading source archive ${archiveUrl} into data/temp...`);
  const res = await fetch(archiveUrl, {
    headers: { 'User-Agent': 'Gate-Extra-Manager/1.0' },
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) {
    throw new AppError(
      503,
      ERROR_CODES.GATE_UNAVAILABLE,
      `下载源码归档失败（${archiveUrl}）：HTTP ${res.status}`,
    );
  }

  await fs.writeFile(archivePath, Buffer.from(await res.arrayBuffer()));
  await extractArchive(archivePath, extractParent);
  await fs.unlink(archivePath).catch(() => undefined);

  const entries = await fs.readdir(extractParent, { withFileTypes: true });
  const topDir = entries.find((e) => e.isDirectory());
  if (!topDir) {
    throw new AppError(500, ERROR_CODES.INTERNAL_ERROR, '源码归档解压后未找到代码目录。');
  }
  await fs.rename(path.join(extractParent, topDir.name), srcDir);
  await fs.rm(extractParent, { recursive: true, force: true }).catch(() => undefined);
  return { shortSha: branch };
}

async function makeWritableRecursive(dirPath: string): Promise<void> {
  if (process.platform === 'win32') return;
  try {
    await fs.chmod(dirPath, 0o700).catch(() => undefined);
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await makeWritableRecursive(fullPath);
      } else {
        await fs.chmod(fullPath, 0o600).catch(() => undefined);
      }
    }
  } catch {
    // Best-effort permission relaxation before rm
  }
}

/**
 * Recursively cleans up a temporary build directory (including read-only Go module cache files)
 * and removes `data/temp` itself if empty.
 */
async function cleanupTempBuildDir(
  tempDir: string,
  tempRoot: string,
  goPath: string | null,
  goEnv: NodeJS.ProcessEnv | null,
  log: (msg: string) => void,
): Promise<void> {
  log(`Cleaning up temporary build environment (${tempDir})...`);
  if (goPath && goEnv) {
    // `go clean -modcache` clears read-only 0444/0555 permissions on module cache cleanly on all platforms
    await execFileAsync(goPath, ['clean', '-modcache'], {
      env: goEnv,
      timeout: 30000,
      windowsHide: true,
    }).catch(() => undefined);
  }
  try {
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // On Linux non-root, read-only 0555 Go module cache dirs cannot be unlinked until chmod 0700
    await makeWritableRecursive(tempDir);
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
      () => undefined,
    );
  }
  // Remove `data/temp` parent directory if now empty
  try {
    const remaining = await fs.readdir(tempRoot);
    if (remaining.length === 0) {
      await fs.rmdir(tempRoot).catch(() => undefined);
    }
  } catch {
    // ignore
  }
}

async function buildGoRepoBinary(options: {
  kernel: ProxyKernelType;
  repoUrl: string;
  branch: string;
  srcSubdir: string;
  executableName: string;
  versionPrefix: string;
  binDir: string;
  dataDir: string;
  targetOs: string;
  targetArch: string;
  onLog?: (message: string) => void;
}): Promise<InstallBinaryResponse> {
  const log = options.onLog ?? (() => undefined);
  const buildEnv = await detectBuildEnvironment(options.dataDir);

  if (
    process.env.GATE_MANAGER_DISABLE_SOURCE_BUILD === '1' ||
    (!buildEnv.goFound && process.env.GATE_MANAGER_DISABLE_TEMP_TOOLCHAIN === '1')
  ) {
    throw new AppError(
      404,
      ERROR_CODES.BINARY_NOT_FOUND,
      '未检测到 Go 编译环境，无法从源码编译内核。请安装 Go 1.26+，或使用预编译下载方式。',
    );
  }

  const tempRoot = path.join(options.dataDir, 'temp');
  const buildId = `${options.srcSubdir}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const tempDir = path.join(tempRoot, buildId);
  const srcDir = path.join(tempDir, 'src');
  const goBuildCache = path.join(tempDir, 'go-build-cache');
  const goModCache = path.join(tempDir, 'go-mod-cache');

  await fs.mkdir(tempDir, { recursive: true });
  await fs.mkdir(goBuildCache, { recursive: true });
  await fs.mkdir(goModCache, { recursive: true });

  let goPath = buildEnv.goPath;
  let goVersion = buildEnv.goVersion || '';
  let tempGoRoot: string | null = null;
  let buildProcessEnv: NodeJS.ProcessEnv | null = null;

  try {
    // 1. Ensure Go toolchain (use host Go if present, otherwise bootstrap temporary Go in data/temp)
    if (!goPath) {
      const tempGo = await installTempGoToolchain(tempDir, log);
      goPath = tempGo.goPath;
      goVersion = tempGo.goVersion;
      tempGoRoot = tempGo.goRoot;
    }

    // 2. Acquire source code into data/temp/<buildId>/src
    const { shortSha } = await acquireRepoSourceToTemp({
      repoUrl: options.repoUrl,
      branch: options.branch,
      srcDir,
      tempDir,
      gitPath: buildEnv.gitPath,
      log,
    });

    // 3. Compile for target OS/Arch into data/bin
    const ext = options.targetOs === 'windows' ? '.exe' : '';
    await fs.mkdir(options.binDir, { recursive: true });
    const targetPath = path.join(options.binDir, options.executableName);
    const tmpPath = `${targetPath}.build.${Date.now()}${ext}`;
    const versionTag = `${options.versionPrefix}-${shortSha}`;

    const envPathPrefix = tempGoRoot ? `${path.join(tempGoRoot, 'bin')}${path.delimiter}` : '';
    buildProcessEnv = {
      ...process.env,
      ...(tempGoRoot ? { GOROOT: tempGoRoot } : {}),
      PATH: `${envPathPrefix}${process.env.PATH || process.env.Path || ''}`,
      CGO_ENABLED: '0',
      GOOS: options.targetOs,
      GOARCH: options.targetArch,
      GOCACHE: goBuildCache,
      GOMODCACHE: goModCache,
    };

    log(
      `Compiling ${options.kernel} (${versionTag}) for ${options.targetOs}/${options.targetArch} with ${goVersion || goPath}...`,
    );
    try {
      await execFileAsync(
        goPath,
        [
          'build',
          '-trimpath',
          `-ldflags=-s -w -X 'go.minekube.com/gate/pkg/version.Version=${versionTag}'`,
          '-o',
          tmpPath,
          '.',
        ],
        {
          cwd: srcDir,
          timeout: 600000,
          windowsHide: true,
          env: buildProcessEnv,
        },
      );
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => undefined);
      const detail =
        err &&
        typeof err === 'object' &&
        'stderr' in err &&
        typeof err.stderr === 'string' &&
        err.stderr.trim()
          ? err.stderr.trim().slice(-600)
          : err instanceof Error
            ? err.message
            : String(err);
      throw new AppError(
        500,
        ERROR_CODES.INTERNAL_ERROR,
        `编译 ${options.kernel}（${options.targetOs}/${options.targetArch}）失败：${detail}`,
      );
    }

    if (process.platform !== 'win32') {
      await fs.chmod(tmpPath, 0o755);
    }

    // Only execute --version probe if built for the current host OS/arch
    const isHostTarget =
      options.targetOs === mapNodePlatformToGoOs() && options.targetArch === mapNodeArchToGoArch();
    let resolvedVersion = versionTag;
    if (isHostTarget) {
      const probe = await probeBinaryVersion(tmpPath);
      if (!probe.ok) {
        await fs.unlink(tmpPath).catch(() => undefined);
        throw new AppError(
          500,
          ERROR_CODES.INTERNAL_ERROR,
          `编译产物校验失败（--version 异常）：${probe.error}`,
        );
      }
      resolvedVersion = probe.version || versionTag;
    }

    try {
      await fs.rename(tmpPath, targetPath);
    } catch {
      await fs.copyFile(tmpPath, targetPath);
      if (process.platform !== 'win32') {
        await fs.chmod(targetPath, 0o755);
      }
      await fs.unlink(tmpPath).catch(() => undefined);
    }

    log(
      `${options.kernel} compiled (${options.targetOs}/${options.targetArch}) -> ${targetPath} (${resolvedVersion})`,
    );
    return {
      installed: true,
      path: targetPath.replace(/\\/g, '/'),
      version: resolvedVersion,
      sha256Verified: false,
      kernel: options.kernel,
      method: 'source_build',
      os: options.targetOs,
      arch: options.targetArch,
    };
  } finally {
    // Always remove temporary workspace (source code, temporary Go toolchain, build/mod caches)
    await cleanupTempBuildDir(tempDir, tempRoot, goPath, buildProcessEnv, log);
  }
}

/**
 * Installs Gate Extra into `data/bin/gate-extra(.exe)`:
 * 1. Reuses an existing runnable binary in `binDir` unless `forceRebuild` is true.
 * 2. Checks NorthlineMC/Gate-Extra GitHub Releases for a matching prebuilt binary (if published).
 * 3. Falls back to cloning/updating `NorthlineMC/Gate-Extra` into `data/src/gate-extra` and
 *    compiling for the detected host OS/Arch (or requested `targetOs`/`targetArch`).
 */
export async function installGateExtraBinary(options: {
  binDir: string;
  dataDir?: string;
  repoUrl?: string;
  branch?: string;
  forceRebuild?: boolean;
  buildFromSource?: boolean;
  targetOs?: string;
  targetArch?: string;
  onLog?: (message: string) => void;
}): Promise<InstallBinaryResponse> {
  const osName = options.targetOs || mapNodePlatformToGoOs();
  const archName = options.targetArch || mapNodeArchToGoArch();
  const ext = osName === 'windows' ? '.exe' : '';
  const dataDir = options.dataDir ?? path.dirname(options.binDir);
  const log = options.onLog ?? (() => undefined);

  if (!options.forceRebuild && !options.buildFromSource) {
    const existing = await detectGateExtraBinary(options.binDir);
    if (existing.found && existing.path) {
      log(`Using existing Gate Extra binary at ${existing.path} (${existing.version ?? 'unknown'})`);
      return {
        installed: true,
        path: existing.path,
        version: existing.version ?? 'gate-extra',
        sha256Verified: false,
        kernel: 'gate_extra',
        method: 'existing_local',
        os: osName,
        arch: archName,
      };
    }
  }

  // Step 1: Try prebuilt release asset from NorthlineMC/Gate-Extra (with SHA-256 verification)
  // unless the user explicitly requested a source build.
  if (!options.buildFromSource && process.env.GATE_MANAGER_DISABLE_SOURCE_BUILD !== '1') {
    try {
      const releaseRes = await fetch(
        'https://api.github.com/repos/NorthlineMC/Gate-Extra/releases/latest',
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'Gate-Extra-Manager/1.0',
          },
          signal: AbortSignal.timeout(10000),
        },
      );
      if (releaseRes.ok) {
        const release = (await releaseRes.json()) as GithubRelease;
        const binaryAsset = release.assets?.find(
          (a) =>
            a.name.includes(`_${osName}_${archName}`) &&
            (ext ? a.name.endsWith(ext) : !a.name.endsWith('.exe') && !a.name.endsWith('.txt')),
        );
        if (binaryAsset) {
          log(`Downloading prebuilt Gate Extra ${release.tag_name} (${binaryAsset.name})...`);
          const checksumAsset = release.assets?.find((a) => a.name === 'checksums.txt');
          const [binRes, checksumText] = await Promise.all([
            fetch(binaryAsset.browser_download_url, {
              headers: { 'User-Agent': 'Gate-Extra-Manager/1.0' },
              signal: AbortSignal.timeout(120000),
            }),
            checksumAsset
              ? fetch(checksumAsset.browser_download_url, {
                  headers: { 'User-Agent': 'Gate-Extra-Manager/1.0' },
                  signal: AbortSignal.timeout(15000),
                }).then((r) => (r.ok ? r.text() : ''))
              : Promise.resolve(''),
          ]);
          if (binRes.ok) {
            const binBytes = Buffer.from(await binRes.arrayBuffer());
            const actualSha = crypto
              .createHash('sha256')
              .update(binBytes)
              .digest('hex')
              .toLowerCase();
            let sha256Verified = false;
            if (checksumText) {
              const matchedLine = checksumText.split(/\r?\n/).find((l) => {
                const parts = l.trim().split(/\s+/);
                if (parts.length < 2) return false;
                return parts[1].replace(/^\*/, '') === binaryAsset.name;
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
            const targetPath = path.join(
              options.binDir,
              osName === 'windows' ? 'gate-extra.exe' : 'gate-extra',
            );
            const tmpPath = `${targetPath}.download.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
            await fs.writeFile(tmpPath, binBytes);
            if (process.platform !== 'win32') {
              await fs.chmod(tmpPath, 0o755);
            }
            try {
              await fs.rename(tmpPath, targetPath);
            } catch {
              await fs.copyFile(tmpPath, targetPath);
              if (process.platform !== 'win32') {
                await fs.chmod(targetPath, 0o755);
              }
              await fs.unlink(tmpPath).catch(() => undefined);
            }
            const probe = await probeBinaryVersion(targetPath);
            if (probe.ok) {
              return {
                installed: true,
                path: targetPath.replace(/\\/g, '/'),
                version: probe.version || release.tag_name,
                sha256Verified,
                kernel: 'gate_extra',
                method: 'release_download',
                os: osName,
                arch: archName,
              };
            }
          }
        }
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      // No published release or unreachable: fall through to source build.
    }
  }

  return buildGoRepoBinary({
    kernel: 'gate_extra',
    repoUrl: (
      options.repoUrl ||
      process.env.GATE_EXTRA_REPO_URL ||
      'https://github.com/NorthlineMC/Gate-Extra.git'
    ).trim(),
    branch: (options.branch || process.env.GATE_EXTRA_BRANCH || 'main').trim(),
    srcSubdir: 'gate-extra',
    executableName: osName === 'windows' ? 'gate-extra.exe' : 'gate-extra',
    versionPrefix: 'extra',
    binDir: options.binDir,
    dataDir,
    targetOs: osName,
    targetArch: archName,
    onLog: log,
  });
}

/**
 * Installs both Gate Extra (`data/bin/gate-extra`) and Official Gate (`data/bin/gate`)
 * side by side so the operator can switch between them anytime with 1 click.
 */
export async function installBothKernels(options: {
  binDir: string;
  dataDir: string;
  version?: string;
  forceRebuild?: boolean;
  buildFromSource?: boolean;
  targetOs?: string;
  targetArch?: string;
  activeKernel?: ProxyKernelType;
  onLog?: (message: string) => void;
}): Promise<InstallBinaryResponse> {
  const extra = await installGateExtraBinary({
    binDir: options.binDir,
    dataDir: options.dataDir,
    forceRebuild: options.forceRebuild,
    buildFromSource: options.buildFromSource,
    targetOs: options.targetOs,
    targetArch: options.targetArch,
    onLog: options.onLog,
  });

  const official = await installGateBinary({
    version: options.version,
    binDir: options.binDir,
    dataDir: options.dataDir,
    buildFromSource: options.buildFromSource,
    forceRebuild: options.forceRebuild,
    targetOs: options.targetOs,
    targetArch: options.targetArch,
    onLog: options.onLog,
  });

  const chosen = options.activeKernel === 'official' ? official : extra;
  return {
    ...chosen,
    kernel: 'both',
    installedKernels: [extra, official],
  };
}
