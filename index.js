// @ts-check
// Pulspeed GitHub Action — zero external dependencies, built-in fetch
'use strict';

// ── Minimal @actions/core implementation ────────────────────────────────────
const fs = require('fs');
const { setTimeout: sleep } = require('timers/promises');

const POLL_INTERVAL_MS = 5_000;
const SCAN_TIMEOUT_MS = 10 * 60_000;

// What the proxy answers while Pulspeed restarts. The request has not reached the app, so it is safe to repeat.
const UNAVAILABLE = [404, 502, 503];
const MAX_ATTEMPTS = 12;

function getInput(name) {
  // The runner keeps hyphens in the name: `api-key` arrives as INPUT_API-KEY.
  return (process.env[`INPUT_${name.toUpperCase()}`] || '').trim();
}

function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (file) {
    fs.appendFileSync(file, `${name}=${value}\n`);
  } else {
    console.log(`::set-output name=${name}::${value}`);
  }
}

function info(msg)    { console.log(msg); }
function setFailed(msg) {
  console.error(`::error::${msg}`);
  process.exit(1);
}

function startGroup(name) { console.log(`::group::${name}`); }
function endGroup()        { console.log('::endgroup::'); }

// ── Main ─────────────────────────────────────────────────────────────────────
async function run() {
  const apiKey         = getInput('api-key');
  const url            = getInput('url');
  const strategy       = getInput('strategy') || 'mobile';
  const budgetScore    = parseInt(getInput('budget-score') || '0', 10);
  const failRegression = parseInt(getInput('fail-on-regression') || '0', 10);
  const baseUrl        = (getInput('base-url') || 'https://pulspeed.ai/api/v2').replace(/\/$/, '');

  if (!apiKey) setFailed('Input "api-key" is required.');
  if (!url)    setFailed('Input "url" is required.');

  const headers = {
    'Authorization': `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  };

  async function api(path, options = {}, attempt = 1) {
    // Resolved against base-url, so '../v1/…' reaches the v1 endpoints of the same host.
    const res = await fetch(new URL(path, `${baseUrl}/`), { ...options, headers });
    if (UNAVAILABLE.includes(res.status) && attempt < MAX_ATTEMPTS) {
      await sleep(POLL_INTERVAL_MS);
      return api(path, options, attempt + 1);
    }
    if (!res.ok) throw new Error(`Pulspeed API error ${res.status}: ${await res.text()}`);
    return (await res.json()).data;
  }

  // ── 1. Run the scan ──────────────────────────────────────────────────────
  info(`⚡ Scanning ${url} (${strategy})…`);

  // Not `wait: true`: a slow page takes minutes, longer than the server keeps a request open.
  let job = await api('scan', {
    method: 'POST',
    body: JSON.stringify({ url, strategy, wait: false }),
  });
  const deadline = Date.now() + SCAN_TIMEOUT_MS;
  while (job.status !== 'done') {
    if (job.status === 'failed') throw new Error(`Scan failed: ${job.error_message}`);
    if (Date.now() > deadline) throw new Error('Scan did not finish within 10 minutes.');
    await sleep(POLL_INTERVAL_MS);
    job = await api(`scan-jobs/${job.id}`);
  }

  // Newest first. Mobile and desktop scores are not comparable, so only the same strategy counts.
  const siteId = job.site_id;
  const [snapshot, previous] = (await api(`../v1/sites/${siteId}/snapshots`))
    .filter(s => s.strategy === strategy);
  if (!snapshot) throw new Error('Pulspeed API returned no result for this scan.');

  const score   = toPercent(snapshot.performance_score);
  const metrics = snapshot.metrics;

  // ── 2. Set outputs ────────────────────────────────────────────────────────
  if (score !== null)       setOutput('performance-score', String(score));
  if (metrics.fcp != null)  setOutput('fcp',  String(metrics.fcp));
  if (metrics.lcp != null)  setOutput('lcp',  String(metrics.lcp));
  if (metrics.tbt != null)  setOutput('tbt',  String(metrics.tbt));
  if (metrics.ttfb != null) setOutput('ttfb', String(metrics.ttfb));
  if (metrics.cls != null)  setOutput('cls',  String(metrics.cls));
  setOutput('snapshot-id', String(snapshot.id));
  setOutput('site-id', String(siteId));

  // ── 3. Print summary ──────────────────────────────────────────────────────
  startGroup('Pulspeed Results');
  info(`URL:               ${url}`);
  info(`Strategy:          ${strategy}`);
  info(`Performance Score: ${score ?? 'N/A'}/100`);
  info('');
  info('Core Web Vitals:');
  info(`  FCP:  ${fmtMs(metrics.fcp)}`);
  info(`  LCP:  ${fmtMs(metrics.lcp)}`);
  info(`  TTI:  ${fmtMs(metrics.tti)}`);
  info(`  TBT:  ${fmtMs(metrics.tbt)}`);
  info(`  TTFB: ${fmtMs(metrics.ttfb)}`);
  info(`  CLS:  ${metrics.cls != null ? metrics.cls.toFixed(3) : 'N/A'}`);
  info('');
  info(`Snapshot ID: ${snapshot.id}  |  Site ID: ${siteId}`);
  info(`Details: https://pulspeed.ai/sites`);
  endGroup();

  // ── 4. Write GitHub Actions Job Summary ──────────────────────────────────
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) {
    const scoreEmoji = score >= 90 ? '🟢' : score >= 50 ? '🟡' : '🔴';
    const summaryMd = [
      `## ${scoreEmoji} Pulspeed Scan — ${url}`,
      '',
      `| Metric | Value |`,
      `|--------|-------|`,
      `| **Performance Score** | **${score ?? 'N/A'}/100** |`,
      `| FCP | ${fmtMs(metrics.fcp)} |`,
      `| LCP | ${fmtMs(metrics.lcp)} |`,
      `| TBT | ${fmtMs(metrics.tbt)} |`,
      `| TTFB | ${fmtMs(metrics.ttfb)} |`,
      `| CLS | ${metrics.cls != null ? metrics.cls.toFixed(3) : 'N/A'} |`,
      '',
      `Strategy: \`${strategy}\` | [View full report](https://pulspeed.ai/sites)`,
    ].join('\n');
    fs.appendFileSync(summaryFile, summaryMd + '\n');
  }

  // ── 5. Budget check ───────────────────────────────────────────────────────
  if (budgetScore > 0 && score !== null && score < budgetScore) {
    setFailed(
      `Performance score ${score}/100 is below the budget of ${budgetScore}. ` +
      `Check the full report: https://pulspeed.ai/sites`
    );
    return;
  }

  if (budgetScore > 0 && score !== null) {
    info(`✅ Score ${score}/100 meets the budget of ${budgetScore}.`);
  }

  // ── 6. Regression check ───────────────────────────────────────────────────
  const previousScore = toPercent(previous?.performance_score);
  if (failRegression > 0 && previousScore !== null && score !== null) {
    const drop = previousScore - score;
    if (drop >= failRegression) {
      setFailed(
        `Performance regression detected: score dropped ${drop} points ` +
        `(${previousScore} → ${score}), the threshold is ${failRegression}. ` +
        `Check: https://pulspeed.ai/sites`
      );
      return;
    }
    info(`✅ No significant regression (${previousScore} → ${score}).`);
  }

  info('✅ Pulspeed scan completed successfully.');
}

// The API returns the score as 0–1.
function toPercent(score) {
  return score == null ? null : Math.round(score * 100);
}

function fmtMs(value) {
  if (value == null) return 'N/A';
  return value < 1000 ? `${Math.round(value)}ms` : `${(value / 1000).toFixed(2)}s`;
}

run().catch(err => setFailed(err.message));
