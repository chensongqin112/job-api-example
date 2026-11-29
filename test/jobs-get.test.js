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

const JOB_KEYS = ['id', 'status', 'n', 'count', 'workerId'];

/**
 * @param {Record<string, unknown>} job
 */
function assertValidJobStatus(job) {
  assert.ok(
    job.status === 'queued' || job.status === 'running' || job.status === 'done',
    `status must be queued, running, or done, got ${job.status}`,
  );
}

/**
 * @param {Record<string, unknown>} job
 */
function assertJobShape(job) {
  for (const key of JOB_KEYS) {
    assert.ok(Object.hasOwn(job, key), `expected job body to include key ${key}`);
  }
  assertValidJobStatus(job);
}

test('GET /jobs/unknown-id returns 404, application/json, and { error: not found }', async () => {
  const { port } = await startServer({ WORKERS: '1' });
  const res = await getJobById(port, 'unknown-id');
  assert.equal(res.status, 404);
  assert.equal(res.contentType, 'application/json');
  assert.deepEqual(res.body, { error: 'not found' });
});

test('GET /jobs/<existing id> returns 200, application/json, and body matching stored job', async () => {
  const { port } = await startServer({ WORKERS: '1' });
  const post = await postJob(port, { n: 10 });
  assert.equal(post.status, 201);

  const list = await getJobs(port);
  const stored = list.body.find((j) => j.id === post.body.id);
  assert.ok(stored, 'expected stored job in GET /jobs');

  const byId = await getJobById(port, post.body.id);
  assert.equal(byId.status, 200);
  assert.equal(byId.contentType, 'application/json');
  assertJobShape(byId.body);
  assert.deepEqual(byId.body, stored);
});

test('GET /jobs/<existing id> after done includes count matching stored job', async () => {
  const { port } = await startServer({ WORKERS: '1' });
  const post = await postJob(port, { n: 10 });
  const id = post.body.id;

  const deadline = Date.now() + 10_000;
  let byId;
  while (Date.now() < deadline) {
    byId = await getJobById(port, id);
    assert.equal(byId.status, 200);
    assert.equal(byId.contentType, 'application/json');
    assertValidJobStatus(byId.body);
    if (byId.body.status === 'done') {
      break;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(byId);
  assert.equal(byId.body.status, 'done');

  const list = await getJobs(port);
  const stored = list.body.find((j) => j.id === id);
  assert.ok(stored);
  assertJobShape(byId.body);
  assert.deepEqual(byId.body, stored);
  assert.equal(byId.body.count, 4);
});