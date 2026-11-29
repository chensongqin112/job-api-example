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

function handleRequest(req, res) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  if (req.method === 'GET' && url.pathname === '/health') {
    const body = JSON.stringify({ workers: poolSize });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(body);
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