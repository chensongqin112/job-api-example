import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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
 * @returns {Promise<{ child: import('node:child_process').ChildProcess, port: number }>}
 */
function startServer(extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...extraEnv };
    delete env.PORT;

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
        resolve({ child, port: Number(match[1]) });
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

/**
 * @param {number} port
 * @param {unknown} body
 */
async function postJob(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    contentType: res.headers.get('content-type'),
    body: await res.json(),
  };
}

/**
 * @param {number} port
 */
async function getJobs(port) {
  const res = await fetch(`http://127.0.0.1:${port}/jobs`);
  const contentType = res.headers.get('content-type');
  const body = await res.json();
  return { status: res.status, contentType, body };
}

test('GET /jobs returns 200, Content-Type application/json, and an array', async () => {
  const { port } = await startServer();
  const list = await getJobs(port);
  assert.equal(list.status, 200);
  assert.equal(list.contentType, 'application/json');
  assert.ok(Array.isArray(list.body));
});

test('GET /jobs lists jobs in creation order after POST { n: 5 } then POST { n: 7 }', async () => {
  const { port } = await startServer();
  const first = await postJob(port, { n: 5 });
  const second = await postJob(port, { n: 7 });
  const list = await getJobs(port);
  assert.equal(list.status, 200);
  assert.equal(list.contentType, 'application/json');
  assert.equal(list.body.length, 2);
  assert.equal(list.body[0].id, first.body.id);
  assert.equal(list.body[0].n, 5);
  assert.equal(list.body[1].id, second.body.id);
  assert.equal(list.body[1].n, 7);
});