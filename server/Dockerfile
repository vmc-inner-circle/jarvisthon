FROM node:22-slim
# 채점기(check.py)를 같은 서버에서 돌리려고 uv(Python)를 같이 둔다
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates python3 && rm -rf /var/lib/apt/lists/* \
 && curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY *.js ./
ENV PORT=8080 STATE_FILE=/data/state.json
EXPOSE 8080
CMD ["node", "index.js"]
