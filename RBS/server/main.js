#!/usr/bin/env node
import { bookToken } from '../shared/book-token.js';
import { ENV_FILE } from '../shared/config.js';
import { readEnvFile } from '../shared/env.js';
import { createSession } from '../core/session.js';
import { createHttpServer } from './http.js';
import { createService } from './service.js';

try {
  const token = process.env.RBS_TOKEN || (await readEnvFile(ENV_FILE)).RBS_TOKEN;
  const session = createSession();
  const onWedged = () => {
    console.error('A browser job would not stop. Exiting so the server can restart clean.');
    setTimeout(() => process.exit(1), 500);
  };
  const server = createHttpServer({ service: createService({ session, onWedged }), token,
    bookToken: await bookToken({ create: true }) });
  const host = process.env.RBS_HOST || '127.0.0.1';
  const port = Number(process.env.RBS_PORT || 8787);
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? `Port ${port} is taken. Is the server already running?` : error.message);
    process.exit(1);
  });
  server.listen(port, host, () => console.error(`RBS server on ${host}:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, async () => {
      server.close();
      await session.close();
      process.exit(0);
    });
  }
} catch (error) {
  console.error(`${error.code ?? 'ERROR'}: ${error.message}`);
  process.exitCode = 1;
}
