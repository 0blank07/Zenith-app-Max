import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2] === 'dev' ? 'dev' : 'build';
const tunnelPort = Number(process.env.ZENITH_DB_TUNNEL_PORT || 15432);
const tunnelHost = '127.0.0.1';
const tunnelTarget = '127.0.0.1:5432';
const useDirectDatabase = process.env.ZENITH_DB_DIRECT === 'true' || projectRoot === '/var/www/zenith';

function run(command, args, options = {}) {
  const { timeoutMs, ...spawnOptions } = options;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', ...spawnOptions });
    let timer = null;

    if (timeoutMs) {
      timer = setTimeout(() => {
        child.kill('SIGTERM');
        setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
        }, 2000);
        reject(new Error(`${command} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    }

    child.once('error', (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code, signal) => {
      if (timer) clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with ${signal ? `signal ${signal}` : `code ${code}`}`));
    });
  });
}

function waitForTunnel(child) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 15000;
    let settled = false;

    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });

    const check = () => {
      if (settled) return;
      if (child.exitCode !== null) {
        settled = true;
        reject(new Error('SSH tunnel exited before it became ready.'));
        return;
      }

      const socket = net.createConnection({ host: tunnelHost, port: tunnelPort });
      socket.once('connect', () => {
        socket.destroy();
        settled = true;
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() >= deadline) {
          settled = true;
          reject(new Error('Timed out waiting for the SSH tunnel.'));
        } else {
          setTimeout(check, 200);
        }
      });
    };

    check();
  });
}

function tunnelDatabaseUrl(value, port) {
  if (!value) return value;
  const url = new URL(value);
  url.hostname = tunnelHost;
  url.port = String(port);
  return url.toString();
}

async function main() {
  if (mode === 'build') {
    await run(process.execPath, ['scripts/prepare-legacy.mjs'], { cwd: projectRoot });
  }

  const databasePort = useDirectDatabase ? 5432 : tunnelPort;
  const tunnel = useDirectDatabase
    ? null
    : spawn('ssh', [
      '-N',
      '-L', `${tunnelPort}:${tunnelTarget}`,
      '-o', 'ExitOnForwardFailure=yes',
      'zenith'
    ], { cwd: projectRoot, stdio: 'ignore', windowsHide: true });

  try {
    if (tunnel) await waitForTunnel(tunnel);

    const env = { ...process.env, PG_HOST: tunnelHost, PG_PORT: String(databasePort) };
    const localEnv = dotenv.config({ path: path.join(projectRoot, '.env.local'), processEnv: {} }).parsed || {};
    for (const key of ['DATABASE_URL', 'BLOG_DATABASE_URL', 'MARKET_DATABASE_URL']) {
      const value = process.env[key] || localEnv[key];
      if (value) env[key] = tunnelDatabaseUrl(value, databasePort);
    }

    if (mode === 'build') {
      try {
        await run(process.execPath, ['scripts/fix-database-urls.mjs'], { cwd: projectRoot, env, timeoutMs: 25000 });
      } catch (err) {
        console.warn(`[AUTO-FIX] Skipped: ${err.message}. Proceeding with build...`);
      }
    }
    await run(process.execPath, ['node_modules/next/dist/bin/next', mode], { cwd: projectRoot, env });
  } finally {
    if (tunnel?.exitCode === null) tunnel.kill();
  }
}

main().catch((error) => {
  console.error(`[${mode.toUpperCase()}] ${error.message}`);
  process.exitCode = 1;
});
