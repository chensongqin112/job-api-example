import { parentPort, threadId } from 'node:worker_threads';

/**
 * @param {number} n
 * @returns {number}
 */
function countPrimesUpTo(n) {
  let count = 0;
  for (let p = 2; p <= n; p++) {
    let prime = true;
    for (let d = 2; d * d <= p; d++) {
      if (p % d === 0) {
        prime = false;
        break;
      }
    }
    if (prime) {
      count++;
    }
  }
  return count;
}

parentPort.on('message', async (msg) => {
  const { jobId, n, holdMs = 0 } =
    /** @type {{ jobId: string, n: number, holdMs?: number }} */ (msg);
  parentPort.postMessage({ type: 'started', jobId, workerId: threadId });
  if (holdMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, holdMs));
  }
  const count = countPrimesUpTo(n);
  parentPort.postMessage({ type: 'done', jobId, count });
});