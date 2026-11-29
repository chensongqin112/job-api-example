# Job API

A local HTTP API that accepts jobs and counts primes on a pool of worker threads. The request handler does not do that work. Jobs stay in memory and are discarded when the process exits.

## Run

Requires Node.js.

```bash
node server.js
```

The process writes `listening <port>` to stdout when it is ready.

| Variable | Meaning |
| --- | --- |
| `PORT` | Port to bind. Unset or `0` uses an ephemeral port. |
| `WORKERS` | Pool size when the value is a positive integer. Otherwise the pool size is `os.availableParallelism()`. |

```bash
PORT=3000 WORKERS=2 node server.js
```

## Test

```bash
npm test
```

On this machine, use `corepack npm test`. `/usr/bin/npm` is Ubuntu's npm 9.2.0 and does not match the installed Node.js.

## API

Every JSON response uses `Content-Type: application/json`.

`GET /health` returns 200 and `{ "workers": <pool size> }`.

`POST /jobs` with `{ "n": 10 }` returns 201 and `{ "id": "<string>", "status": "queued" }` or `"running"`. `n` is an integer and must be at least 2. Optional `holdMs` is an integer of 0 or more. The worker waits that many milliseconds, then counts primes.

`GET /jobs/<id>` returns 200 and `{ "id", "status", "n", "count", "workerId" }`. `status` is `queued`, `running`, or `done`. `count` is null until `done`, then the count of primes `p` with `2 <= p <= n`. `workerId` is null until a worker starts the job, then that worker's thread id. For `n` of 10 the done count is 4. For `n` of 2 the done count is 1. An unknown id returns 404 and `{ "error": "not found" }`.

`GET /jobs` returns 200 and an array of those job objects, in creation order.

A `POST /jobs` body with missing `n`, a non-integer `n`, `n` below 2, or an invalid `holdMs` returns 400 and stores no job.
