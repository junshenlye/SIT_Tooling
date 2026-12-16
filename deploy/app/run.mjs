// Runs the programs that make up one container. If any of them stops, the container stops and Docker restarts it.
import { spawn } from 'node:child_process';

const groups = {
  core: ['RBS/server/main.js', 'xsite/server/main.js'],
  claude: ['hub/server.js', 'RBS/mcp/http.js', 'xsite/mcp/http.js'],
  telegram: ['router/main.js', 'RBS/telegram/main.js', 'xsite/telegram/main.js'],
};
const programs = groups[process.argv[2]];
if (!programs) {
  console.error(`Usage: run.mjs ${Object.keys(groups).join(' | ')}`);
  process.exit(2);
}

let code;
const children = programs.map(program => {
  const child = spawn(process.execPath, [`/app/${program}`], { stdio: 'inherit' });
  child.on('exit', status => {
    if (code === undefined) console.error(`${program} stopped (${status ?? 'signal'}). Stopping the container.`);
    stop(status || 1);
  });
  return child;
});

function stop(status) {
  if (code !== undefined) return;
  code = status;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 8000).unref();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));
process.on('exit', () => { if (code !== undefined) process.exitCode = code; });
