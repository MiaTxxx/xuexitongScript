import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(fileURLToPath(import.meta.url), '..', '..');
const require = createRequire(import.meta.url);
const electronBin = require('electron');
const viteBin = resolve(appRoot, 'node_modules', 'vite', 'bin', 'vite.js');
const devUrl = 'http://127.0.0.1:5179';

const viteProc = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', '5179', '--strictPort'], {
  cwd: appRoot,
  stdio: 'inherit',
});

async function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`等待 Vite 开发服务器超时：${url}`);
}

const cleanup = (code = 0) => {
  if (viteProc && !viteProc.killed) {
    try { viteProc.kill(); } catch { /* ignore */ }
  }
  process.exit(code);
};

try {
  await waitForServer(devUrl);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  cleanup(1);
}
const env = { ...process.env, XXT_DEV_URL: devUrl };
delete env.ELECTRON_RUN_AS_NODE;

const electronProc = spawn(electronBin, ['.'], {
  cwd: appRoot,
  env,
  stdio: 'inherit',
});

electronProc.on('exit', (code) => cleanup(code ?? 0));
viteProc.on('exit', (code) => {
  if (!electronProc.killed) {
    try { electronProc.kill(); } catch { /* ignore */ }
  }
  process.exit(code ?? 0);
});
process.on('SIGINT', () => cleanup(0));
process.on('SIGTERM', () => cleanup(0));
