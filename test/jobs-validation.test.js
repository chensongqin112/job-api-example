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

test('POST /jobs with body {} returns 400 and Content-Type application/json', async () => {
  const { port } = await startServer();
  const post = await postJob(port, {});
  assert.equal(post.status, 400);
  assert.equal(post.contentType, 'application/json');

  const list = await getJobs(port);
  assert.equal(list.status, 200);
  assert.equal(list.contentType, 'application/json');
  assert.deepEqual(list.body, []);
});

test('POST /jobs with non-integer n returns 400', async () => {
  const { port } = await startServer();
  const post = await postJob(port, { n: 1.5 });
  assert.equal(post.status, 400);
  assert.equal(post.contentType, 'application/json');

  const list = await getJobs(port);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body, []);
});

test('POST /jobs with n less than 2 returns 400', async () => {
  const { port } = await startServer();
  for (const n of [0, 1, -1]) {
    const post = await postJob(port, { n });
    assert.equal(post.status, 400);
    assert.equal(post.contentType, 'application/json');

    const list = await getJobs(port);
    assert.equal(list.status, 200);
    assert.deepEqual(list.body, []);
  }
});

test('POST /jobs with non-integer holdMs returns 400 and stores no job', async () => {
  const { port } = await startServer();
  const post = await postJob(port, { n: 10, holdMs: 1.5 });
  assert.equal(post.status, 400);
  assert.equal(post.contentType, 'application/json');

  const list = await getJobs(port);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body, []);
});

test('POST /jobs with holdMs less than 0 returns 400 and stores no job', async () => {
  const { port } = await startServer();
  const post = await postJob(port, { n: 10, holdMs: -1 });
  assert.equal(post.status, 400);
  assert.equal(post.contentType, 'application/json');

  const list = await getJobs(port);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body, []);
});