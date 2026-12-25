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
    process.platform === 'win32' ? 'C:\\Program Files\\Go\\bin\\go.exe' : '/usr/local/go/bin/go',
    '/opt/go/bin/go',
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

export async function getKernelInventory(options: {
  binDir: string;
  dataDir: string;
  activeBinaryPath?: string;
}): Promise<KernelInventoryResponse> {
  const osName = mapNodePlatformToGoOs();
  const archName = mapNodeArchToGoArch();
  const officialPath = path.resolve(path.join(options.binDir, gateExecutableName()));

  const [extraInfo, officialInfo, buildEnv] = await Promise.all([
    detectGateExtraBinary(options.binDir),
    detectGateBinary({ customPath: officialPath }),
    detectBuildEnvironment(options.dataDir),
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
        os: osName,
        arch: archName,
        error: officialInfo.error,
      },
    },
    buildEnv,
  };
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
  if (!buildEnv.goFound || !buildEnv.goPath) {
    throw new AppError(
      404,
      ERROR_CODES.BINARY_NOT_FOUND,
      '未检测到 Go 编译环境，无法从源码编译内核。请安装 Go 1.26+，或使用预编译下载方式。',
    );
  }
  if (!buildEnv.gitFound || !buildEnv.gitPath) {
    throw new AppError(
      404,
      ERROR_CODES.BINARY_NOT_FOUND,
      '未检测到 Git，无法拉取源码仓库。请安装 Git，或使用预编译下载方式。',
    );
  }

  const srcDir = path.join(options.dataDir, 'src', options.srcSubdir);
  await fs.mkdir(path.dirname(srcDir), { recursive: true });

  const hasGitDir = await fs
    .stat(path.join(srcDir, '.git'))
    .then((st) => st.isDirectory())
    .catch(() => false);

  try {
    if (hasGitDir) {
      log(`Updating ${options.kernel} source in ${srcDir} (${options.branch})...`);
      await execFileAsync(buildEnv.gitPath, ['fetch', '--depth', '1', 'origin', options.branch], {
        cwd: srcDir,
        timeout: 180000,
        windowsHide: true,
      });
      await execFileAsync(buildEnv.gitPath, ['reset', '--hard', 'FETCH_HEAD'], {
        cwd: srcDir,
        timeout: 30000,
        windowsHide: true,
      });
    } else {
      await fs.rm(srcDir, { recursive: true, force: true }).catch(() => undefined);
      log(`Cloning ${options.repoUrl} (${options.branch}) into ${srcDir}...`);
      await execFileAsync(
        buildEnv.gitPath,
        ['clone', '--depth', '1', '--branch', options.branch, options.repoUrl, srcDir],
        {
          timeout: 240000,
          windowsHide: true,
        },
      );
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new AppError(
      503,
      ERROR_CODES.GATE_UNAVAILABLE,
      `拉取 ${options.kernel} 源码失败（${options.repoUrl}）：${detail}`,
    );
  }

  let shortSha = 'dev';
  try {
    const { stdout } = await execFileAsync(buildEnv.gitPath, ['rev-parse', '--short', 'HEAD'], {
      cwd: srcDir,
      timeout: 10000,
      windowsHide: true,
    });
    shortSha = stdout.trim() || 'dev';
  } catch {
    // Non-fatal
  }

  const ext = options.targetOs === 'windows' ? '.exe' : '';
  await fs.mkdir(options.binDir, { recursive: true });
  const targetPath = path.join(options.binDir, options.executableName);
  const tmpPath = `${targetPath}.build.${Date.now()}${ext}`;
  const versionTag = `${options.versionPrefix}-${shortSha}`;
  const goBuildCache = path.join(options.dataDir, 'cache', 'go-build');
  const goModCache = path.join(options.dataDir, 'cache', 'go-mod');
  await fs.mkdir(goBuildCache, { recursive: true });
  await fs.mkdir(goModCache, { recursive: true });

  log(
    `Compiling ${options.kernel} (${versionTag}) for ${options.targetOs}/${options.targetArch} with ${buildEnv.goVersion || buildEnv.goPath}...`,
  );
  try {
    await execFileAsync(
      buildEnv.goPath,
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
        env: {
          ...process.env,
          CGO_ENABLED: '0',
          GOOS: options.targetOs,
          GOARCH: options.targetArch,
          GOCACHE: goBuildCache,
          GOMODCACHE: goModCache,
        },
      },
    );
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    const detail =
      err && typeof err === 'object' && 'stderr' in err && typeof err.stderr === 'string' && err.stderr.trim()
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

  // Step 1: Try prebuilt release asset from NorthlineMC/Gate-Extra if available
  if (!options.forceRebuild && !options.buildFromSource) {
    try {
      const releaseRes = await fetch(
        'https://api.github.com/repos/NorthlineMC/Gate-Extra/releases/latest',
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'Gate-Extra-Manager/1.0',
          },
          signal: AbortSignal.timeout(8000),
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
          const binRes = await fetch(binaryAsset.browser_download_url, {
            headers: { 'User-Agent': 'Gate-Extra-Manager/1.0' },
            signal: AbortSignal.timeout(120000),
          });
          if (binRes.ok) {
            const binBytes = Buffer.from(await binRes.arrayBuffer());
            await fs.mkdir(options.binDir, { recursive: true });
            const targetPath = path.join(options.binDir, gateExtraExecutableName());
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
            const probe = await probeBinaryVersion(targetPath);
            if (probe.ok) {
              return {
                installed: true,
                path: targetPath.replace(/\\/g, '/'),
                version: probe.version || release.tag_name,
                sha256Verified: false,
                kernel: 'gate_extra',
                method: 'release_download',
                os: osName,
                arch: archName,
              };
            }
          }
        }
      }
    } catch {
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
