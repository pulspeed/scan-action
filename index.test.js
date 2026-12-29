'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { mkdtempSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

const snapshot = (id, score, strategy = 'mobile') => ({
  id, strategy, performance_score: score,
  metrics: { fcp: 900, lcp: 1800, tti: 2000, tbt: 50, ttfb: 120, cls: 0.01 },
});

// Runs the action the way the GitHub runner does, against a fake Pulspeed API.
async function runAction(inputs, { snapshots = [], job = { status: 'done' }, failures = [] }) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url} ${req.headers.authorization}`);
    const routes = {
      'POST /api/v2/scan': { id: 7, site_id: 3, ...job },
      'GET /api/v1/sites/3/snapshots': snapshots,
    };
    const data = routes[`${req.method} ${req.url}`];
    const failure = failures.shift();
    if (failure) return res.writeHead(failure).end('unavailable');
    res.writeHead(data ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  const output = join(mkdtempSync(join(tmpdir(), 'scan-action-')), 'output');
  const env = { PATH: process.env.PATH, GITHUB_OUTPUT: output };
  const all = {
    'api-key': 'secret', url: 'https://example.com',
    'base-url': `http://127.0.0.1:${server.address().port}/api/v2`, ...inputs,
  };
  for (const [name, value] of Object.entries(all)) env[`INPUT_${name.toUpperCase()}`] = value;

  const child = spawn(process.execPath, [join(__dirname, 'index.js')], { env });
  let log = '';
  child.stdout.on('data', chunk => { log += chunk; });
  child.stderr.on('data', chunk => { log += chunk; });
  const code = await new Promise(resolve => child.on('close', resolve));
  server.close();
  return { code, log, requests, output };
}

test('sends the api key and reports the score as 0-100', async () => {
  const result = await runAction({ 'budget-score': '80' }, { snapshots: [snapshot(2, 0.87)] });

  assert.strictEqual(result.code, 0, result.log);
  assert.match(result.requests[0], /Bearer secret$/);
  assert.match(readFileSync(result.output, 'utf8'), /^performance-score=87$/m);
});

test('fails when the score is below the budget', async () => {
  const result = await runAction({ 'budget-score': '90' }, { snapshots: [snapshot(2, 0.87)] });

  assert.strictEqual(result.code, 1);
  assert.match(result.log, /87\/100 is below the budget of 90/);
});

test('compares with the previous scan of the same strategy', async () => {
  const history = [snapshot(4, 0.7), snapshot(3, 0.99, 'desktop'), snapshot(2, 0.72), snapshot(1, 0.95)];

  const small = await runAction({ 'fail-on-regression': '5' }, { snapshots: history });
  assert.strictEqual(small.code, 0, small.log);
  assert.match(small.log, /72 → 70/);

  const big = await runAction({ 'fail-on-regression': '2' }, { snapshots: history });
  assert.strictEqual(big.code, 1);
  assert.match(big.log, /dropped 2 points/);
});

test('fails with the reason when the scan fails', async () => {
  const result = await runAction({}, { job: { status: 'failed', error_message: 'Monthly scan limit reached.' } });

  assert.strictEqual(result.code, 1);
  assert.match(result.log, /Monthly scan limit reached/);
});

test('retries while the API is briefly unavailable', async () => {
  const result = await runAction({}, { snapshots: [snapshot(2, 0.87)], failures: [404, 502] });

  assert.strictEqual(result.code, 0, result.log);
  assert.strictEqual(result.requests.length, 4);
});

test('does not retry a rejected api key', async () => {
  const result = await runAction({}, { failures: [401] });

  assert.strictEqual(result.code, 1);
  assert.match(result.log, /API error 401/);
  assert.strictEqual(result.requests.length, 1);
});
