# Pulspeed Scan Action

Run a [Pulspeed](https://pulspeed.ai) performance scan in CI/CD and optionally **fail the build** if performance budgets aren't met.

## Usage

```yaml
- uses: pulspeed/scan-action@v1
  with:
    api-key: ${{ secrets.PULSPEED_API_KEY }}
    url: https://staging.example.com
    budget-score: 80
```

## Inputs

| Input | Required | Default | Description |
|-------|----------|---------|-------------|
| `api-key` | ✓ | — | Pulspeed API token ([get one](https://pulspeed.ai/api-tokens)) |
| `url` | ✓ | — | URL to scan |
| `strategy` | — | `mobile` | `mobile` or `desktop` |
| `budget-score` | — | `0` | Fail if score < this value. `0` = disabled |
| `fail-on-regression` | — | `0` | Fail if score dropped ≥ N points vs the previous scan with the same strategy. `0` = disabled |
| `base-url` | — | `https://pulspeed.ai/api/v2` | Override for self-hosted |

## Outputs

| Output | Description |
|--------|-------------|
| `performance-score` | Score 0–100 |
| `fcp` | First Contentful Paint (ms) |
| `lcp` | Largest Contentful Paint (ms) |
| `tbt` | Total Blocking Time (ms) |
| `ttfb` | Time to First Byte (ms) |
| `cls` | Cumulative Layout Shift |
| `snapshot-id` | Pulspeed snapshot ID |
| `site-id` | Pulspeed site ID |

## Examples

### Minimum score gate

```yaml
name: Performance

on:
  pull_request:
  push:
    branches: [main]

jobs:
  perf:
    runs-on: ubuntu-latest
    steps:
      - uses: pulspeed/scan-action@v1
        with:
          api-key: ${{ secrets.PULSPEED_API_KEY }}
          url: https://staging.example.com
          budget-score: 80
```

### Fail on regression

```yaml
- uses: pulspeed/scan-action@v1
  with:
    api-key: ${{ secrets.PULSPEED_API_KEY }}
    url: ${{ env.STAGING_URL }}
    fail-on-regression: 5   # fail if score dropped ≥5 pts
```

### Read outputs in next step

```yaml
- uses: pulspeed/scan-action@v1
  id: perf
  with:
    api-key: ${{ secrets.PULSPEED_API_KEY }}
    url: https://staging.example.com

- name: Comment score on PR
  run: |
    echo "Score: ${{ steps.perf.outputs.performance-score }}/100"
    echo "LCP:   ${{ steps.perf.outputs.lcp }}ms"
```

### Full example with desktop + score comment

```yaml
name: Lighthouse CI

on:
  pull_request:

jobs:
  lighthouse:
    runs-on: ubuntu-latest
    steps:
      - name: Scan staging (mobile)
        uses: pulspeed/scan-action@v1
        id: mobile
        with:
          api-key: ${{ secrets.PULSPEED_API_KEY }}
          url: ${{ env.STAGING_URL }}
          strategy: mobile
          budget-score: 75

      - name: Scan staging (desktop)
        uses: pulspeed/scan-action@v1
        id: desktop
        with:
          api-key: ${{ secrets.PULSPEED_API_KEY }}
          url: ${{ env.STAGING_URL }}
          strategy: desktop
          budget-score: 85

      - name: Summary
        run: |
          echo "Mobile:  ${{ steps.mobile.outputs.performance-score }}/100"
          echo "Desktop: ${{ steps.desktop.outputs.performance-score }}/100"
```

## Setup

1. Create a Pulspeed account at [pulspeed.ai](https://pulspeed.ai)
2. Create a token on the [API tokens](https://pulspeed.ai/api-tokens) page with the `scan:write` and `metrics:read` scopes
3. Add it to your GitHub repository secrets as `PULSPEED_API_KEY`

The first run adds the URL to your Pulspeed sites with a daily scan. Daily scans count towards your monthly limit; you can switch the site to weekly on Pulspeed.

## License

[MIT](LICENSE) © [Pulspeed](https://pulspeed.ai)
