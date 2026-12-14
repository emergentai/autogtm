FROM node:24-alpine
RUN apk add --no-cache su-exec
# Claude Code, for AUTOGTM_LLM=claude-code (runs on a Claude subscription instead of an API key).
ARG CLAUDE_CODE_VERSION=2.1.346
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} && npm cache clean --force
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY bin ./bin
COPY src ./src
COPY site ./site
COPY deploy/entrypoint.sh /entrypoint.sh
ENV AUTOGTM_DATA=/data AUTOGTM_HOST=0.0.0.0 PORT=8080 NODE_NO_WARNINGS=1 DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1
VOLUME /data
EXPOSE 8080
ENTRYPOINT ["/entrypoint.sh"]
CMD ["node", "bin/autogtm.js", "serve"]
