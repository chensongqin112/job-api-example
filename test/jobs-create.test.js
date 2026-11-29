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

test('POST /jobs with { n: 10 } returns 201 with id and queued or running status', async () => {
  const { port } = await startServer();
  const post = await postJob(port, { n: 10 });
  assert.equal(post.status, 201);
  assert.equal(post.contentType, 'application/json');
  assert.equal(typeof post.body.id, 'string');
  assert.ok(post.body.id.length > 0);
  assert.ok(
    post.body.status === 'queued' || post.body.status === 'running',
    `expected status queued or running, got ${post.body.status}`,
  );

  const list = await getJobs(port);
  assert.equal(list.status, 200);
  assert.equal(list.contentType, 'application/json');
  assert.equal(list.body.length, 1);
  assert.equal(list.body[0].id, post.body.id);
  assert.equal(list.body[0].n, 10);
});