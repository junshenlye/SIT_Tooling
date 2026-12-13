// With RBS_TIMING=1 the server prints how long each step took. Labels are fixed names and RBS paths, never data.
export async function timed(label, work) {
  if (process.env.RBS_TIMING !== '1') return work();
  const start = performance.now();
  try {
    return await work();
  } finally {
    console.error(`timing ${String(Math.round(performance.now() - start)).padStart(6)} ms  ${label}`);
  }
}
