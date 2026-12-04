# Keep this version equal to playwright-core in RBS/package.json.
FROM mcr.microsoft.com/playwright:v1.65.0-noble
WORKDIR /app/RBS
COPY RBS/package.json RBS/package-lock.json ./
RUN npm ci --omit=dev
COPY RBS/core core
COPY RBS/server server
COPY RBS/client client
COPY RBS/cli cli
COPY RBS/telegram telegram
ENV RBS_BROWSER=bundled RBS_ENV_FILE=/run/secrets/sit.env RBS_DATA_DIR=/data HOME=/tmp
USER pwuser
CMD ["node", "server/main.js"]
