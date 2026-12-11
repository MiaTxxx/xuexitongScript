import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(fileURLToPath(import.meta.url), '..', '..');
const sourceSrcDir = resolve(appRoot, '..', 'desktop-cli', 'src');
const stageDir = join(appRoot, '.engine-stage');
const stageSrcDir = join(stageDir, 'src');

if (!existsSync(sourceSrcDir)) {
  console.error(`[sync-engine] 未找到只读源目录：${sourceSrcDir}`);
  process.exit(1);
}

const mjsFiles = readdirSync(sourceSrcDir)
  .filter((name) => name.endsWith('.mjs'))
  .sort();

if (mjsFiles.length === 0) {
  console.error(`[sync-engine] 源目录中未找到 .mjs 文件：${sourceSrcDir}`);
  process.exit(1);
}

mkdirSync(stageSrcDir, { recursive: true });

// 清理 staging 中已不存在的旧文件
for (const existing of readdirSync(stageSrcDir)) {
  if (!mjsFiles.includes(existing)) {
    rmSync(join(stageSrcDir, existing), { force: true });
  }
}

const files = {};
const overallHash = createHash('sha256');
for (const name of mjsFiles) {
  const srcPath = join(sourceSrcDir, name);
  const dstPath = join(stageSrcDir, name);
  const buf = readFileSync(srcPath);
  const hash = createHash('sha256').update(buf).digest('hex');
  files[name] = hash;
  overallHash.update(`${name}:${hash}\n`);
  const needsCopy = !existsSync(dstPath) || createHash('sha256').update(readFileSync(dstPath)).digest('hex') !== hash;
  if (needsCopy) {
    copyFileSync(srcPath, dstPath);
  }
}

const manifest = {
  version: overallHash.digest('hex').slice(0, 16),
  fileCount: mjsFiles.length,
  syncedAt: new Date().toISOString(),
  sourceRelative: '../desktop-cli/src',
  files,
};

writeFileSync(join(stageDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`[sync-engine] 已只读同步 ${mjsFiles.length} 个引擎模块 -> .engine-stage/ (rev ${manifest.version})`);
