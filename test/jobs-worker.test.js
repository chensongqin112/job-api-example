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
 * @param {string} id
 */
async function getJobById(port, id) {
  const res = await fetch(`http://127.0.0.1:${port}/jobs/${id}`);
  return {
    status: res.status,
    contentType: res.headers.get('content-type'),
    body: await res.json(),
  };
}

/**
 * @param {number} port
 * @param {string} id
 */
async function pollUntilDone(port, id) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const res = await getJobById(port, id);
    assert.equal(res.status, 200);
    if (res.body.status === 'done') {
      return res.body;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`job ${id} did not reach done within timeout`);
}

test('POST { n: 10 } completes with count 4', async () => {
  const { port } = await startServer({ WORKERS: '1' });
  const post = await postJob(port, { n: 10 });
  assert.equal(post.status, 201);
  const done = await pollUntilDone(port, post.body.id);
  assert.equal(done.count, 4);
  assert.equal(done.n, 10);
});

test('POST { n: 2 } completes with count 1', async () => {
  const { port } = await startServer({ WORKERS: '1' });
  const post = await postJob(port, { n: 2 });
  const done = await pollUntilDone(port, post.body.id);
  assert.equal(done.count, 1);
});

test('GET /jobs/:id has count null while status is not done', async () => {
  const { port } = await startServer({ WORKERS: '1' });
  const post = await postJob(port, { n: 50_000 });
  let sawNullCount = false;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const res = await getJobById(port, post.body.id);
    assert.equal(res.status, 200);
    if (res.body.status === 'done') {
      break;
    }
    assert.equal(res.body.count, null);
    sawNullCount = true;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.ok(sawNullCount, 'expected at least one poll before done with count null');
});

test('after worker starts job, GET /jobs/:id workerId is non-null', async () => {
  const { port } = await startServer({ WORKERS: '1' });
  const post = await postJob(port, { n: 10 });
  let workerId = null;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const res = await getJobById(port, post.body.id);
    assert.equal(res.status, 200);
    if (res.body.workerId !== null) {
      workerId = res.body.workerId;
      break;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.ok(typeof workerId === 'number' && workerId !== 0, 'expected non-null worker thread id');
});