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

test('WORKERS=2: two jobs with holdMs 200 run concurrently on distinct workers', async () => {
  const { port } = await startServer({ WORKERS: '2' });
  const first = await postJob(port, { n: 2, holdMs: 200 });
  const second = await postJob(port, { n: 2, holdMs: 200 });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const a = await getJobById(port, first.body.id);
    const b = await getJobById(port, second.body.id);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);

    const aInFlight = a.body.status === 'running' || a.body.status === 'done';
    const bInFlight = b.body.status === 'running' || b.body.status === 'done';
    if (
      aInFlight &&
      bInFlight &&
      a.body.workerId !== null &&
      b.body.workerId !== null &&
      a.body.status !== 'done' &&
      b.body.status !== 'done'
    ) {
      assert.notEqual(
        a.body.workerId,
        b.body.workerId,
        'expected distinct worker thread ids while both jobs in-flight',
      );
      return;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('did not observe both jobs in-flight with distinct workerIds');
});