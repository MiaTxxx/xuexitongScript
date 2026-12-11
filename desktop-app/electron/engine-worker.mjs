import module from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const sendToParent = (msg) => {
  if (process.parentPort) {
    process.parentPort.postMessage(msg);
  } else if (typeof process.send === 'function') {
    process.send(msg);
  }
};

const onParentMessage = (handler) => {
  if (process.parentPort) {
    process.parentPort.on('message', (ev) => handler(ev.data));
  } else {
    process.on('message', handler);
  }
};

// 若 Electron 内置 Node 运行时裁剪了 node:sea，仅在本 worker 进程内提供轻量兜底，避免改动 desktop-cli 源码
async function ensureNodeSeaShim() {
  try {
    await import('node:sea');
    return;
  } catch {
    if (typeof module.registerHooks === 'function') {
      module.registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === 'node:sea') {
            return { shortCircuit: true, url: 'data:text/javascript,export default { isSea: () => false }; export const isSea = () => false;' };
          }
          return nextResolve(specifier, context);
        },
      });
    } else if (typeof module.register === 'function') {
      const hookSource = `
        export async function resolve(specifier, context, nextResolve) {
          if (specifier === 'node:sea') {
            return { shortCircuit: true, url: 'data:text/javascript,export default { isSea: () => false }; export const isSea = () => false;' };
          }
          return nextResolve(specifier, context);
        }
      `;
      module.register(`data:text/javascript,${encodeURIComponent(hookSource)}`);
    }
  }
}

let serverHandle = null;
let shuttingDown = false;

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    if (serverHandle && typeof serverHandle.close === 'function') {
      await serverHandle.close();
    }
  } catch (err) {
    sendToParent({ type: 'log', level: 'warn', message: `shutdown error: ${err?.message || err}` });
  } finally {
    sendToParent({ type: 'shutdown-done' });
    setTimeout(() => process.exit(0), 120);
  }
}

onParentMessage((msg) => {
  if (msg?.type === 'shutdown') {
    shutdown();
  }
});

process.on('uncaughtException', (err) => {
  sendToParent({ type: 'log', level: 'error', message: `uncaughtException: ${err?.stack || err}` });
});
process.on('unhandledRejection', (reason) => {
  sendToParent({ type: 'log', level: 'error', message: `unhandledRejection: ${reason?.stack || reason}` });
});

async function boot() {
  const runtimeSrcDir = process.env.XXT_ENGINE_SRC_DIR || '';
  const ephemeralPassword = process.env.XXT_ENGINE_EPHEMERAL_PASSWORD || '';
  if (!runtimeSrcDir || !ephemeralPassword) {
    throw new Error('缺少必要的本地引擎启动环境变量');
  }

  await ensureNodeSeaShim();

  const configMod = await import(pathToFileURL(join(runtimeSrcDir, 'config.mjs')).href);
  const webMod = await import(pathToFileURL(join(runtimeSrcDir, 'web-server.mjs')).href);

  const config = configMod.loadConfig();
  serverHandle = await webMod.startWebServer(config, {
    host: '127.0.0.1',
    port: 0,
    setPassword: ephemeralPassword,
  });

  sendToParent({
    type: 'ready',
    port: serverHandle.port,
    host: '127.0.0.1',
    pid: process.pid,
    dataDir: configMod.getDataDir(),
  });
}

boot().catch((err) => {
  sendToParent({
    type: 'fatal',
    error: err?.stack || err?.message || String(err),
  });
  setTimeout(() => process.exit(1), 150);
});
