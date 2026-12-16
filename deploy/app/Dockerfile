# One image for all of our code. compose.yaml decides which part each container runs.
# Keep this version equal to playwright-core in RBS/package.json and xsite/package.json.
FROM mcr.microsoft.com/playwright:v1.65.0-noble
WORKDIR /app
COPY RBS/package.json RBS/package-lock.json RBS/
COPY xsite/package.json xsite/package-lock.json xsite/
COPY deploy/hub/package.json deploy/hub/package-lock.json hub/
RUN for d in RBS xsite hub; do (cd $d && npm ci --omit=dev) || exit 1; done
COPY RBS/shared RBS/shared
COPY RBS/core RBS/core
COPY RBS/server RBS/server
COPY RBS/client RBS/client
COPY RBS/cli RBS/cli
COPY RBS/telegram RBS/telegram
COPY RBS/mcp RBS/mcp
COPY xsite/core xsite/core
COPY xsite/server xsite/server
COPY xsite/client xsite/client
COPY xsite/cli xsite/cli
COPY xsite/telegram xsite/telegram
COPY xsite/mcp xsite/mcp
COPY deploy/hub/auth.js deploy/hub/metrics.js deploy/hub/server.js hub/
COPY deploy/router/package.json deploy/router/router.js deploy/router/main.js router/
COPY deploy/app/run.mjs ./
ENV RBS_BROWSER=bundled XSITE_BROWSER=bundled \
  RBS_ENV_FILE=/run/secrets/sit.env XSITE_ENV_FILE=/run/secrets/sit.env HOME=/tmp
USER pwuser
ENTRYPOINT ["node", "/app/run.mjs"]
