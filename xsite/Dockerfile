# Keep this version equal to playwright-core in package.json.
FROM mcr.microsoft.com/playwright:v1.65.0-noble
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY core core
COPY server server
COPY client client
COPY cli cli
COPY mcp mcp
COPY telegram telegram
ENV XSITE_BROWSER=bundled XSITE_ENV_FILE=/run/secrets/sit.env XSITE_DATA_DIR=/data \
  XSITE_SNAPSHOT_DIR=/data/snapshot HOME=/tmp
USER pwuser
CMD ["node", "server/main.js"]
