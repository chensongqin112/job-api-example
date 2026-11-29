import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, after } from 'node:test';

const projectRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverPath = path.join(projectRoot, 'server.js');

/** @type {import('node:child_process').ChildProcess[]} */
const children = [];

after(() => {
  for (const child of children) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }
});

/**
 * @param {Record<string, string | undefined>} [extraEnv]
 * @returns {Promise<{ child: import('node:child_process').ChildProcess, port: number, stdout: string }>}
 */
function startServer(extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...extraEnv };
    delete env.PORT;
    if (extraEnv.PORT !== undefined) {
      env.PORT = extraEnv.PORT;
    }

    const child = spawn(process.execPath, [serverPath], {
      cwd: projectRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);

    let stdout = '';
    const tryResolve = () => {
      const match = stdout.match(/listening (\d+)/);
      if (match) {
        resolve({
          child,
          port: Number(match[1]),
          stdout,
        });
      }
    };

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      tryResolve();
    });

    child.stderr.on('data', (chunk) => {
      reject(new Error(chunk.toString()));
    });

    child.on('error', reject);

    child.on('exit', (code, signal) => {
      if (!stdout.match(/listening (\d+)/)) {
        reject(new Error(`server exited early: code=${code} signal=${signal}\n${stdout}`));
      }
    });

    setTimeout(() => {
      if (!stdout.match(/listening (\d+)/)) {
        reject(new Error(`timed out waiting for listen\n${stdout}`));
        child.kill('SIGTERM');
      }
    }, 5000).unref();
  });
}

async function fetchHealth(port) {
  const res = await fetch(`http://127.0.0.1:${port}/health`);
  const contentType = res.headers.get('content-type');
  const body = await res.json();
  return { status: res.status, contentType, body };
}

test('PORT unset prints listening <port> on stdout', async () => {
  const { stdout, port } = await startServer();
  assert.match(stdout, /listening \d+/);
  assert.ok(port > 0);
});

test('PORT=0 prints listening <port> on stdout', async () => {
  const { stdout, port } = await startServer({ PORT: '0' });
  assert.match(stdout, /listening \d+/);
  assert.ok(port > 0);
});

test('GET /health default workers equals os.availableParallelism()', async () => {
  const { port } = await startServer();
  const { status, contentType, body } = await fetchHealth(port);
  assert.equal(status, 200);
  assert.equal(contentType, 'application/json');
  assert.equal(body.workers, os.availableParallelism());
});

test('GET /health with WORKERS=3 reports workers 3', async () => {
  const { port } = await startServer({ WORKERS: '3' });
  const { status, contentType, body } = await fetchHealth(port);
  assert.equal(status, 200);
  assert.equal(contentType, 'application/json');
  assert.equal(body.workers, 3);
});