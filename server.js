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
const workers = [];
/** @type {unknown[]} */
const jobs = [];

function startWorkerPool() {
  const workerPath = path.join(__dirname, 'worker.js');
  for (let i = 0; i < poolSize; i++) {
    workers.push(new Worker(workerPath));
  }
}

function shutdownWorkers() {
  for (const w of workers) {
    w.terminate();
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
 * @returns {boolean}
 */
function isValidJobN(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return false;
  }
  const n = /** @type {{ n?: unknown }} */ (body).n;
  return Number.isInteger(n) && n >= 2;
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
    sendJson(res, 200, jobs);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/jobs') {
    readJsonBody(req)
      .then((body) => {
        if (!isValidJobN(body)) {
          sendJson(res, 400, { error: 'invalid n' });
          return;
        }
        const n = /** @type {{ n: number }} */ (body).n;
        const id = randomUUID();
        const status = 'queued';
        jobs.push({ id, n, status });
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