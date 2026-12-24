import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const repoRoot = resolve(pkgRoot, '..', '..');
const targetDir = resolve(repoRoot, 'node_modules', '@gate-manager', 'shared');

rmSync(targetDir, { recursive: true, force: true });
mkdirSync(targetDir, { recursive: true });
cpSync(resolve(pkgRoot, 'package.json'), resolve(targetDir, 'package.json'));
cpSync(resolve(pkgRoot, 'dist'), resolve(targetDir, 'dist'), { recursive: true });
console.log(`Synced @gate-manager/shared -> ${targetDir}`);
