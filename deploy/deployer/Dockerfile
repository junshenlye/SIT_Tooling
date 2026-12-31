# The deployer gets its own small image: it needs the Docker and git programs, and the app image must not have them.
FROM docker:28-cli
RUN apk add --no-cache nodejs git openssh-client
WORKDIR /deployer
COPY deploy/deployer/package.json deploy/deployer/deployer.js deploy/deployer/main.js ./
ENTRYPOINT ["node", "/deployer/main.js"]
