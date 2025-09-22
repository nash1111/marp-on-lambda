FROM oven/bun:1.2.8-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    chromium \
    libnss3 \
    libatk-bridge2.0-0 \
    libgtk-3-0 \
    libdrm2 \
    libxkbcommon0 \
    libxcomposite1 \
    libxdamage1 \
    libxrandr2 \
    libgbm1 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libreoffice \
    fonts-noto-cjk \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /var/task

COPY package.json bun.lock ./
RUN bun install --ci

COPY app.js entry.js ./

ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
  PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=1 \
  PATH="/var/task/node_modules/.bin:${PATH}"

ENTRYPOINT ["bun", "run", "entry.js"]
