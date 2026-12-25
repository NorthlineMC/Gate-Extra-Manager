import { cpSync, lstatSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const repoRoot = resolve(pkgRoot, '..', '..');
const targetDir = resolve(repoRoot, 'node_modules', '@gate-manager', 'shared');

let shouldSkip = false;
try {
  const st = lstatSync(targetDir);
  if (st.isSymbolicLink() || st.isDirectory()) {
    try {
      if (realpathSync(targetDir) === realpathSync(pkgRoot)) {
        shouldSkip = true;
      }
    } catch {
      // Broken symlink — safe to remove and replace below
    }
  }
} catch {
  // targetDir does not exist yet
}

if (shouldSkip) {
  console.log(`@gate-manager/shared already linked to ${pkgRoot}; skipping copy.`);
  process.exit(0);
}

rmSync(targetDir, { recursive: true, force: true });
mkdirSync(targetDir, { recursive: true });
cpSync(resolve(pkgRoot, 'package.json'), resolve(targetDir, 'package.json'));
cpSync(resolve(pkgRoot, 'dist'), resolve(targetDir, 'dist'), { recursive: true });
console.log(`Synced @gate-manager/shared -> ${targetDir}`);
