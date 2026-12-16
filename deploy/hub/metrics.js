// Request timings in Prometheus text format. Only system names, tool names and durations: never arguments or results.
import { createServer } from 'node:http';

const BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 90];
const safe = value => /^[a-z0-9_]{1,64}$/.test(value) ? value : 'other';

export function createMetrics() {
  const series = new Map();
  function observe(name, labels, seconds, ok) {
    const text = Object.entries(labels).map(([key, value]) => `${key}="${safe(value)}"`).join(',');
    const key = `${name}|${text}`;
    if (!series.has(key)) {
      if (series.size >= 500) return;
      series.set(key, { name, text, buckets: BUCKETS.map(() => 0), sum: 0, count: 0, ok: 0, error: 0 });
    }
    const entry = series.get(key);
    BUCKETS.forEach((limit, i) => { if (seconds <= limit) entry.buckets[i] += 1; });
    entry.sum += seconds;
    entry.count += 1;
    entry[ok ? 'ok' : 'error'] += 1;
  }
  function render() {
    const lines = [];
    for (const { name, text, buckets, sum, count, ok, error } of series.values()) {
      BUCKETS.forEach((limit, i) => lines.push(`${name}_duration_seconds_bucket{${text},le="${limit}"} ${buckets[i]}`));
      lines.push(`${name}_duration_seconds_bucket{${text},le="+Inf"} ${count}`,
        `${name}_duration_seconds_sum{${text}} ${sum}`, `${name}_duration_seconds_count{${text}} ${count}`,
        `${name}_total{${text},outcome="ok"} ${ok}`, `${name}_total{${text},outcome="error"} ${error}`);
    }
    return `${lines.join('\n')}\n`;
  }
  async function timed(name, labels, task, succeeded = () => true) {
    const start = performance.now();
    let ok = false;
    try {
      const result = await task();
      ok = succeeded(result);
      return result;
    } finally {
      observe(name, labels, (performance.now() - start) / 1000, ok);
    }
  }
  const serve = port => createServer((request, response) =>
    response.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' }).end(render())).listen(port);
  return { observe, render, timed, serve };
}
