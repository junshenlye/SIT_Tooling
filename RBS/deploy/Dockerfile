# Keep this version equal to playwright-core in package.json.
FROM mcr.microsoft.com/playwright:v1.65.0-noble
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY shared shared
COPY core core
COPY server server
COPY client client
COPY cli cli
COPY telegram telegram
COPY mcp mcp
ENV RBS_BROWSER=bundled RBS_ENV_FILE=/run/secrets/sit.env RBS_DATA_DIR=/data HOME=/tmp
USER pwuser
CMD ["node", "server/main.js"]
