FROM node:22-slim
# 채점기(check.py)를 같은 서버에서 돌리려고 uv(Python)를 같이 둔다
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates python3 && rm -rf /var/lib/apt/lists/* \
 && curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY *.js *.html ./
# 연습 채점 묶음(build-problems.py로 만든다, git에는 없다). 채점기 의존성을 미리 받아 둔다
COPY problems ./problems
RUN for f in problems/judge.py problems/*/check.py; do uv run -q "$f" --help >/dev/null 2>&1 || true; done
# 서버형 문항 서버(problems/*/server/serve.sh)가 쓰는 Pillow를 미리 받아 둔다
RUN uv run -q --no-project --python 3.11 --with 'pillow>=11' python -c "import PIL"
COPY start.sh ./
ENV PORT=8080 STATE_FILE=/data/state.json PROBLEMS_DIR=/app/problems
EXPOSE 8080
CMD ["sh", "start.sh"]
