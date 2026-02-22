// @ts-check
// Pulspeed GitHub Action — zero external dependencies, Node 20 built-in fetch
'use strict';

// ── Minimal @actions/core implementation ────────────────────────────────────
const fs = require('fs');

function getInput(name) {
  return (process.env[`INPUT_${name.toUpperCase().replace(/-/g, '_')}`] || '').trim();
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
function warning(msg) { console.log(`::warning::${msg}`); }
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

  // ── 1. Trigger synchronous scan ──────────────────────────────────────────
  info(`⚡ Scanning ${url} (${strategy})…`);

  let scanResp;
  try {
    const res = await fetch(`${baseUrl}/scan`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ url, strategy, wait: true }),
    });

    if (!res.ok) {
      const body = await res.text();
      setFailed(`Pulspeed API error ${res.status}: ${body}`);
      return;
    }
    scanResp = await res.json();
  } catch (err) {
    setFailed(`Network error calling Pulspeed API: ${err.message}`);
    return;
  }

  const snapshot = scanResp.data;
  if (!snapshot) {
    setFailed('Unexpected response from Pulspeed API: no data field.');
    return;
  }

  const score   = snapshot.performance_score ?? null;
  const metrics = snapshot.metrics ?? {};
  const siteId  = scanResp.meta?.site_id ?? snapshot.site_id ?? '';

  // ── 2. Set outputs ────────────────────────────────────────────────────────
  if (score !== null)       setOutput('performance-score', String(score));
  if (metrics.fcp != null)  setOutput('fcp',  String(metrics.fcp));
  if (metrics.lcp != null)  setOutput('lcp',  String(metrics.lcp));
  if (metrics.tbt != null)  setOutput('tbt',  String(metrics.tbt));
  if (metrics.ttfb != null) setOutput('ttfb', String(metrics.ttfb));
  if (metrics.cls != null)  setOutput('cls',  String(metrics.cls));
  if (snapshot.id)          setOutput('snapshot-id', String(snapshot.id));
  if (siteId)               setOutput('site-id', String(siteId));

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
  if (snapshot.id) {
    info('');
    info(`Snapshot ID: ${snapshot.id}  |  Site ID: ${siteId}`);
    info(`Details: https://pulspeed.ai/sites/${siteId}`);
  }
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
      `Strategy: \`${strategy}\` | [View full report](https://pulspeed.ai/sites/${siteId})`,
    ].join('\n');
    fs.appendFileSync(summaryFile, summaryMd + '\n');
  }

  // ── 5. Budget check ───────────────────────────────────────────────────────
  if (budgetScore > 0 && score !== null && score < budgetScore) {
    setFailed(
      `Performance score ${score}/100 is below the budget of ${budgetScore}. ` +
      `Check the full report: https://pulspeed.ai/sites/${siteId}`
    );
    return;
  }

  if (budgetScore > 0 && score !== null) {
    info(`✅ Score ${score}/100 meets the budget of ${budgetScore}.`);
  }

  // ── 6. Regression check ───────────────────────────────────────────────────
  if (failRegression > 0 && siteId) {
    let previousScore = null;

    try {
      const metRes = await fetch(
        `${baseUrl}/metrics?url=${encodeURIComponent(url)}&period=7d`,
        { headers }
      );
      if (metRes.ok) {
        const metData = await metRes.json();
        const history = metData.data?.history ?? [];
        // history is newest-first; index 0 = current, index 1 = previous
        if (history.length >= 2) {
          previousScore = history[1]?.performance_score ?? null;
        }
      }
    } catch {
      warning('Could not fetch metrics history for regression check.');
    }

    if (previousScore !== null && score !== null) {
      const drop = previousScore - score;
      if (drop >= failRegression) {
        setFailed(
          `Performance regression detected: score dropped ${drop.toFixed(1)} points ` +
          `(${previousScore} → ${score}), exceeding the threshold of ${failRegression}. ` +
          `Check: https://pulspeed.ai/sites/${siteId}`
        );
        return;
      }
      info(`✅ No significant regression (${previousScore} → ${score}, drop: ${drop.toFixed(1)} pts).`);
    }
  }

  info('✅ Pulspeed scan completed successfully.');
}

function fmtMs(value) {
  if (value == null) return 'N/A';
  return value < 1000 ? `${Math.round(value)}ms` : `${(value / 1000).toFixed(2)}s`;
}

run().catch(err => setFailed(`Unexpected error: ${err.message}`));
