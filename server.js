import { randomUUID } from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolvePoolSize() {
  const raw = process.env.WORKERS;
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (Number.isInteger(n) && n > 0) {
      return n;
    }
  }
  return os.availableParallelism();
}

const poolSize = resolvePoolSize();
/** @type {{ worker: Worker, busy: boolean }[]} */
const workers = [];
/** @type {{ id: string, n: number, holdMs: number, status: string, count: number | null, workerId: number | null }[]} */
const jobs = [];
/** @type {string[]} */
const pendingJobIds = [];

function startWorkerPool() {
  const workerPath = path.join(__dirname, 'worker.js');
  for (let i = 0; i < poolSize; i++) {
    const worker = new Worker(workerPath);
    const slot = { worker, busy: false };
    worker.on('message', (msg) => handleWorkerMessage(slot, msg));
    workers.push(slot);
  }
}

/**
 * @param {{ worker: Worker, busy: boolean }} slot
 * @param {unknown} msg
 */
function handleWorkerMessage(slot, msg) {
  if (msg === null || typeof msg !== 'object') {
    return;
  }
  const { type, jobId } = /** @type {{ type?: string, jobId?: string }} */ (msg);
  const job = jobs.find((j) => j.id === jobId);
  if (!job) {
    return;
  }

  if (type === 'started') {
    const { workerId } = /** @type {{ workerId: number }} */ (msg);
    job.status = 'running';
    job.workerId = workerId;
    return;
  }

  if (type === 'done') {
    const { count } = /** @type {{ count: number }} */ (msg);
    job.status = 'done';
    job.count = count;
    slot.busy = false;
    dispatchJobs();
  }
}

function dispatchJobs() {
  for (const slot of workers) {
    if (slot.busy) {
      continue;
    }
    const nextId = pendingJobIds.shift();
    if (nextId === undefined) {
      break;
    }
    const job = jobs.find((j) => j.id === nextId);
    if (!job || job.status !== 'queued') {
      continue;
    }
    slot.busy = true;
    slot.worker.postMessage({ jobId: job.id, n: job.n, holdMs: job.holdMs });
  }
}

/**
 * @param {{ id: string, n: number, holdMs: number, status: string, count: number | null, workerId: number | null }} job
 */
function jobToJson(job) {
  return {
    id: job.id,
    status: job.status,
    n: job.n,
    count: job.count,
    workerId: job.workerId,
  };
}

function shutdownWorkers() {
  for (const { worker } of workers) {
    worker.terminate();
  }
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<unknown>}
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString();
      if (raw === '') {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * @param {unknown} body
 * @returns {{ ok: true, n: number, holdMs: number } | { ok: false, error: string }}
 */
function parseJobBody(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'invalid n' };
  }
  const { n, holdMs } = /** @type {{ n?: unknown, holdMs?: unknown }} */ (body);
  if (!Number.isInteger(n) || n < 2) {
    return { ok: false, error: 'invalid n' };
  }
  if (holdMs !== undefined) {
    if (!Number.isInteger(holdMs) || holdMs < 0) {
      return { ok: false, error: 'invalid holdMs' };
    }
    return { ok: true, n, holdMs };
  }
  return { ok: true, n, holdMs: 0 };
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function handleRequest(req, res) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  if (req.method === 'GET' && url.pathname === '/health') {
    sendJson(res, 200, { workers: poolSize });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/jobs') {
    sendJson(res, 200, jobs.map(jobToJson));
    return;
  }
  const jobIdMatch = req.method === 'GET' && url.pathname.match(/^\/jobs\/([^/]+)$/);
  if (jobIdMatch) {
    const id = jobIdMatch[1];
    const job = jobs.find((j) => j.id === id);
    if (!job) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    sendJson(res, 200, jobToJson(job));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/jobs') {
    readJsonBody(req)
      .then((body) => {
        const parsed = parseJobBody(body);
        if (!parsed.ok) {
          sendJson(res, 400, { error: parsed.error });
          return;
        }
        const { n, holdMs } = parsed;
        const id = randomUUID();
        const job = {
          id,
          n,
          holdMs,
          status: 'queued',
          count: null,
          workerId: null,
        };
        jobs.push(job);
        pendingJobIds.push(id);
        dispatchJobs();
        const status = job.status === 'queued' ? 'queued' : 'running';
        sendJson(res, 201, { id, status });
      })
      .catch(() => {
        sendJson(res, 400, { error: 'invalid json' });
      });
    return;
  }
  res.writeHead(404);
  res.end();
}

function listenPortFromEnv() {
  const raw = process.env.PORT;
  if (raw === undefined || raw === '' || raw === '0') {
    return 0;
  }
  const port = Number(raw);
  return Number.isInteger(port) && port >= 0 ? port : 0;
}

export function createServer() {
  startWorkerPool();
  return http.createServer(handleRequest);
}

function main() {
  const server = createServer();
  const port = listenPortFromEnv();
  server.listen(port, () => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr !== null ? addr.port : port;
    console.log(`listening ${actualPort}`);
  });
  const stop = () => {
    server.close();
    shutdownWorkers();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main();
}