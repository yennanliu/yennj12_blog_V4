---
title: "Docker 完整指南（三）：進階應用與生產實踐"
date: 2025-10-11T11:30:00+08:00
draft: false
weight: 3
description: "深入探討 Docker 進階主題，包含 Dockerfile 最佳實踐、多階段建立、Docker Compose 編排、網路進階配置、安全性強化、效能優化與生產環境部署策略。"
categories: ["all", "engineering", "infrastructure"]
tags: ["Docker", "容器編排", "微服務", "CI/CD", "效能優化", "生產部署", "DevOps"]
authors: ["yen"]
readTime: "29 min"
series: ["docker-complete-guide"]
---

> 本文的指令與版本於 2026-12 以 Docker Engine 29 查核；Docker 每季都有變動，請以官方文件為主。

## 🎯 前言

經過前兩篇文章的學習，我們已經掌握了 Docker 的基礎概念與指令操作。本文將深入探討 Docker 的進階應用，涵蓋從開發到生產環境的完整實踐。

**本文重點：**
- Dockerfile 最佳實踐與優化
- 多階段建立（Multi-stage Build）
- Docker Compose 完整應用
- 網路進階配置
- 安全性強化
- 效能調校
- 生產環境部署策略

## 📝 Dockerfile 深度解析

### Dockerfile 指令完整對照表

| 指令 | 作用 | 層級影響 | 範例 |
|------|------|----------|------|
| **FROM** | 指定基礎映像 | 是 | `FROM node:22-alpine` |
| **LABEL** | 新增元資料 | 否 | `LABEL version="1.0"` |
| **RUN** | 執行指令 | 是 | `RUN npm install` |
| **CMD** | 容器啟動指令 | 否 | `CMD ["npm", "start"]` |
| **ENTRYPOINT** | 容器進入點 | 否 | `ENTRYPOINT ["python"]` |
| **COPY** | 複製檔案 | 是 | `COPY app.py /app/` |
| **ADD** | 複製並解壓 | 是 | `ADD archive.tar.gz /app/` |
| **ENV** | 設定環境變數 | 否 | `ENV NODE_ENV=production` |
| **ARG** | 建立時變數 | 否 | `ARG VERSION=1.0` |
| **WORKDIR** | 設定工作目錄 | 否 | `WORKDIR /app` |
| **EXPOSE** | 聲明埠 | 否 | `EXPOSE 8080` |
| **VOLUME** | 定義掛載點 | 否 | `VOLUME ["/data"]` |
| **USER** | 切換使用者 | 否 | `USER appuser` |
| **HEALTHCHECK** | 健康檢查 | 否 | `HEALTHCHECK CMD curl -f http://localhost/` |
| **ONBUILD** | 觸發器指令 | 否 | `ONBUILD COPY . /app` |
| **SHELL** | 設定 Shell | 否 | `SHELL ["/bin/bash", "-c"]` |
| **STOPSIGNAL** | 停止訊號 | 否 | `STOPSIGNAL SIGTERM` |

### Dockerfile 最佳實踐

#### 1. 基礎映像選擇

```dockerfile
# ❌ 不推薦：使用完整版本
FROM ubuntu:latest

# ✅ 推薦：使用 Alpine 基礎映像
FROM node:22-alpine

# ✅ 推薦：使用 Distroless（最小化）
FROM gcr.io/distroless/nodejs22-debian12

# ✅ 推薦：指定確切版本
FROM python:3.12.8-slim-bookworm
```

**映像大小對照**（linux/amd64 的壓縮後下載大小，2026-12 由各 registry 的 manifest 加總各層而得；解壓後會更大）：

| 基礎映像 | 下載大小 | 適用場景 |
|----------|----------|----------|
| `ubuntu:24.04` | 約 30 MB | 需要完整發行版工具 |
| `node:22` | 約 409 MB | 開發環境 |
| `node:22-slim` | 約 80 MB | 較小生產映像（glibc） |
| `node:22-alpine` | 約 62 MB | 較小生產映像（musl） |
| `distroless/nodejs22-debian12` | 約 53 MB | 沒有 shell 與套件管理器，攻擊面最小 |

#### 2. 層級優化技巧

```dockerfile
# ❌ 不推薦：每個 RUN 建立一層
FROM ubuntu:22.04
RUN apt-get update
RUN apt-get install -y python3
RUN apt-get install -y python3-pip
RUN pip3 install flask

# ✅ 推薦：合併 RUN 指令
FROM ubuntu:22.04
RUN apt-get update && \
    apt-get install -y \
        python3 \
        python3-pip && \
    pip3 install flask && \
    rm -rf /var/lib/apt/lists/*

# ✅ 更好讀：使用 heredoc（Docker 23.0+）
# 要加 set -e，否則只有最後一行的結果會決定建立成敗
FROM ubuntu:22.04
RUN <<EOF
set -e
apt-get update
apt-get install -y python3 python3-pip
pip3 install flask
rm -rf /var/lib/apt/lists/*
EOF
```

#### 3. 快取優化策略

```dockerfile
# ❌ 不推薦：先複製所有檔案
FROM node:22-alpine
WORKDIR /app
COPY . .
RUN npm install

# ✅ 推薦：先複製相依套件清單，利用快取
FROM node:22-alpine
WORKDIR /app

# 先複製相依套件定義檔案
COPY package*.json ./
RUN npm ci

# 再複製程式碼（只改程式碼時，上面的 npm ci 會直接用快取）
COPY . .
RUN npm run build
```

**快取策略說明：**

```mermaid
graph TB
    A[COPY package.json] -->|快取命中| B[使用快取的 npm install]
    A -->|檔案變更| C[重新執行 npm install]
    B --> D[COPY 原始碼]
    C --> D
    D -->|程式碼變更| E[重新建立]
    D -->|程式碼未變| F[使用快取]

    style B fill:#4ecdc4
    style F fill:#4ecdc4
    style C fill:#ff6b6b
    style E fill:#ff6b6b
```

#### 4. .dockerignore 檔案

```bash
# .dockerignore 範例

# 版本控制
.git
.gitignore
.svn

# 相依套件目錄
node_modules
bower_components
__pycache__
*.pyc
.Python

# 建立產物
dist
build
*.egg-info
target

# IDE 設定
.idea
.vscode
*.swp
*.swo
*~

# 日誌與臨時檔案
*.log
npm-debug.log*
logs
tmp
temp

# 測試相關
coverage
.nyc_output
.pytest_cache
*.test

# 文件
README.md
CHANGELOG.md
LICENSE
docs

# CI/CD
.github
.gitlab-ci.yml
.travis.yml
Jenkinsfile

# Docker
Dockerfile*
docker-compose*.yml
.dockerignore

# 環境變數（敏感資訊）
.env
.env.local
.env.*.local
secrets.yml
```

### 完整的 Dockerfile 範例

#### Node.js 應用程式

```dockerfile
# 使用官方 Node.js 18 Alpine 映像
FROM node:22-alpine AS base

# 新增元資料
LABEL maintainer="devops@example.com" \
      version="1.0.0" \
      description="Node.js Application"

# 安裝 dumb-init（正確處理訊號）
RUN apk add --no-cache dumb-init

# 設定工作目錄
WORKDIR /app

# 設定環境變數
ENV NODE_ENV=production \
    PORT=3000

# ===== 相依套件階段 =====
FROM base AS dependencies

# 複製相依套件定義檔案
COPY package*.json ./

# 安裝正式環境套件
RUN npm ci --omit=dev && \
    npm cache clean --force

# ===== 建立階段 =====
FROM base AS build

# 複製相依套件定義檔案
COPY package*.json ./

# 安裝所有相依套件；base 已設 NODE_ENV=production，不加 --include=dev 會略過開發用套件
RUN npm ci --include=dev && \
    npm cache clean --force

# 複製原始碼
COPY . .

# 執行建立（如果需要）
RUN npm run build

# ===== 生產階段 =====
FROM base AS production

# 建立非 root 使用者
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001 -G nodejs

# 從相依套件階段複製 node_modules
COPY --from=dependencies --chown=nodejs:nodejs /app/node_modules ./node_modules

# 從建立階段複製建立產物
COPY --from=build --chown=nodejs:nodejs /app/dist ./dist
COPY --chown=nodejs:nodejs package*.json ./

# 切換到非 root 使用者
USER nodejs

# 暴露埠
EXPOSE 3000

# 健康檢查
HEALTHCHECK --interval=30s --timeout=3s --start-period=40s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:3000/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# 使用 dumb-init 啟動應用
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/server.js"]
```

#### Python Flask 應用

```dockerfile
# ===== 建立階段 =====
FROM python:3.12-slim AS builder

# 設定工作目錄
WORKDIR /app

# 安裝建置用套件
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
        gcc \
        python3-dev && \
    rm -rf /var/lib/apt/lists/*

# 複製相依套件清單（需包含 flask 與 gunicorn）
COPY requirements.txt .

# 安裝 Python 套件到虛擬環境
RUN python -m venv /opt/venv && \
    /opt/venv/bin/pip install --no-cache-dir -r requirements.txt

# ===== 生產階段 =====
FROM python:3.12-slim

# 設定標籤
LABEL maintainer="devops@example.com"

# 安裝執行期套件
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
        curl && \
    rm -rf /var/lib/apt/lists/* && \
    rm -rf /tmp/* /var/tmp/*

# 建立應用使用者
RUN useradd -m -u 1000 -s /bin/bash appuser

# 設定工作目錄
WORKDIR /app

# 從建立階段複製虛擬環境
COPY --from=builder /opt/venv /opt/venv

# 設定環境變數
ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    FLASK_APP=app.py

# 複製應用程式碼
COPY --chown=appuser:appuser . .

# 切換到非 root 使用者
USER appuser

# 暴露埠
EXPOSE 5000

# 健康檢查
HEALTHCHECK --interval=30s --timeout=3s --start-period=40s --retries=3 \
    CMD curl -f http://localhost:5000/health || exit 1

# 啟動應用
CMD ["gunicorn", "--bind", "0.0.0.0:5000", "--workers", "4", "app:app"]
```

## 🔨 多階段建立（Multi-stage Build）

### 多階段建立的優勢

```mermaid
graph LR
    A[原始碼] --> B[建立階段]
    B --> C[編譯產物]
    C --> D[生產階段]
    D --> E[最終映像]

    B -.->|不包含| E
    C -->|只複製需要的| E

    style B fill:#ff6b6b
    style D fill:#4ecdc4
    style E fill:#a8e6cf
```

**效益對照表：**

| 項目 | 單階段建立 | 多階段建立 |
|------|------------|------------|
| **映像大小** | 大（含完整工具鏈） | 小（只含執行所需檔案） |
| **建立工具** | 包含 | 不包含 |
| **安全性** | 低（包含編譯器） | 高（只有執行檔） |
| **建立時間** | 較快 | 稍慢（但可快取） |
| **維護性** | 低 | 高 |

### Go 應用多階段範例

```dockerfile
# ===== 建立階段 =====
FROM golang:1.26-alpine AS builder

# 安裝建立工具
RUN apk add --no-cache git ca-certificates tzdata

# 設定工作目錄
WORKDIR /build

# 複製 go mod 檔案
COPY go.mod go.sum ./

# 下載相依套件
RUN go mod download && \
    go mod verify

# 複製原始碼
COPY . .

# 建立應用（不寫死 GOARCH，否則在 ARM 主機上會得到無法執行的映像）
RUN CGO_ENABLED=0 GOOS=linux go build \
    -ldflags='-w -s -extldflags "-static"' \
    -a \
    -o /app/server \
    ./cmd/server

# ===== 生產階段 =====
FROM scratch

# 從 builder 複製必要檔案
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=builder /usr/share/zoneinfo /usr/share/zoneinfo
COPY --from=builder /app/server /server

# 設定時區
ENV TZ=Asia/Taipei

# 暴露埠
EXPOSE 8080

# 非 root 使用者
USER 65534:65534

# 啟動應用
ENTRYPOINT ["/server"]
```

最終映像只有執行檔、CA 憑證與時區資料，不含 Go 工具鏈。用 `docker images` 比較 `--target builder` 與最終映像，就能看到自己專案的實際差距。

### Java Spring Boot 多階段範例

```dockerfile
# ===== 建立階段 =====
FROM maven:3.9-eclipse-temurin-21 AS build

WORKDIR /build

# 複製 pom.xml 並下載相依套件（快取優化）
COPY pom.xml .
RUN mvn dependency:go-offline -B

# 複製原始碼並建立（分層指令需 Spring Boot 3.3+）
COPY src ./src
RUN mvn clean package -DskipTests && \
    java -Djarmode=tools -jar target/*.jar extract --layers --launcher --destination extracted

# ===== 生產階段 =====
FROM eclipse-temurin:21-jre-alpine

# 設定標籤
LABEL maintainer="devops@example.com"

# 安裝工具
RUN apk add --no-cache curl

# 建立應用使用者
RUN addgroup -g 1000 spring && \
    adduser -D -u 1000 -G spring spring

WORKDIR /app

# 從建立階段複製分層
COPY --from=build --chown=spring:spring /build/extracted/dependencies/ ./
COPY --from=build --chown=spring:spring /build/extracted/spring-boot-loader/ ./
COPY --from=build --chown=spring:spring /build/extracted/snapshot-dependencies/ ./
COPY --from=build --chown=spring:spring /build/extracted/application/ ./

USER spring

EXPOSE 8080

# 健康檢查
HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
    CMD curl -f http://localhost:8080/actuator/health || exit 1

# 啟動應用
ENTRYPOINT ["java", "org.springframework.boot.loader.launch.JarLauncher"]
```

## 🎭 Docker Compose 深入應用

### Docker Compose 檔案結構

```yaml
services:       # 服務定義
  service-name:
    build:      # 建立配置
    image:      # 映像名稱
    ports:      # 埠映射
    volumes:    # 資料卷掛載
    environment: # 環境變數
    depends_on: # 相依關係
    networks:   # 網路配置
    deploy:     # 部署配置
    healthcheck: # 健康檢查

volumes:        # 資料卷定義
networks:       # 網路定義
configs:        # 配置定義
secrets:        # 金鑰定義
```

### 完整的生產級 Compose 範例

```yaml
# ========== 服務定義 ==========
services:

  # Nginx 反向代理
  nginx:
    image: nginx:alpine
    container_name: nginx-proxy
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./nginx/nginx.conf:/etc/nginx/nginx.conf:ro
      - ./nginx/conf.d:/etc/nginx/conf.d:ro
      - ./nginx/ssl:/etc/nginx/ssl:ro
      - nginx-cache:/var/cache/nginx
      - nginx-logs:/var/log/nginx
    networks:
      - frontend
    depends_on:
      - web
    healthcheck:
      test: ["CMD", "wget", "--quiet", "--tries=1", "--spider", "http://127.0.0.1/health"]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 40s
    labels:
      - "com.example.description=Nginx reverse proxy"
      - "com.example.department=ops"
      - "com.example.environment=production"

  # Web 應用
  web:
    build:
      context: ./app
      dockerfile: Dockerfile
      target: production
      args:
        - NODE_ENV=production
        - BUILD_DATE=${BUILD_DATE}
        - VERSION=${VERSION}
    image: myapp:${VERSION:-latest}
    container_name: web-app
    restart: unless-stopped
    # 不發佈埠：外部流量一律經過 nginx
    environment:
      - NODE_ENV=production
      - PORT=3000
      - DATABASE_URL=postgres://postgres:${DB_PASSWORD}@postgres:5432/myapp
      - REDIS_URL=redis://:${REDIS_PASSWORD}@redis:6379
      - LOG_LEVEL=${LOG_LEVEL:-info}
      - JWT_SECRET=${JWT_SECRET}
    volumes:
      - app-logs:/app/logs
      - app-uploads:/app/uploads
    networks:
      - frontend
      - backend
      - monitoring
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy
    # healthcheck 沿用 Dockerfile 的 HEALTHCHECK
    deploy:
      resources:
        limits:
          cpus: '2.0'
          memory: 1G
        reservations:
          cpus: '0.5'
          memory: 512M
    logging:
      driver: "json-file"
      options:
        max-size: "10m"
        max-file: "3"

  # PostgreSQL 資料庫
  postgres:
    image: postgres:${POSTGRES_VERSION:-15}-alpine
    container_name: postgres-db
    restart: unless-stopped
    # 不發佈埠：只有 backend 網路內的服務能連線
    environment:
      - POSTGRES_USER=postgres
      - POSTGRES_PASSWORD=${DB_PASSWORD}
      - POSTGRES_DB=myapp
      - POSTGRES_INITDB_ARGS=--encoding=UTF-8 --lc-collate=C --lc-ctype=C
      - PGDATA=/var/lib/postgresql/data/pgdata
    volumes:
      - postgres-data:/var/lib/postgresql/data
      - ./database/init:/docker-entrypoint-initdb.d:ro
      - ./database/backup:/backup
    networks:
      - backend
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 10s
      timeout: 5s
      retries: 5
      start_period: 30s
    deploy:
      resources:
        limits:
          memory: 2G
    command:
      - "postgres"
      - "-c"
      - "max_connections=200"
      - "-c"
      - "shared_buffers=256MB"
      - "-c"
      - "effective_cache_size=1GB"

  # Redis 快取
  redis:
    image: redis:7-alpine
    container_name: redis-cache
    restart: unless-stopped
    environment:
      - REDISCLI_AUTH=${REDIS_PASSWORD}  # 供健康檢查的 redis-cli 使用
    volumes:
      - redis-data:/data
      - ./redis/redis.conf:/usr/local/etc/redis/redis.conf:ro
    networks:
      - backend
    healthcheck:
      test: ["CMD-SHELL", "redis-cli ping | grep -q PONG"]
      interval: 10s
      timeout: 3s
      retries: 5
    command: ["redis-server", "/usr/local/etc/redis/redis.conf", "--requirepass", "${REDIS_PASSWORD}"]
    deploy:
      resources:
        limits:
          memory: 512M

  # 背景工作器
  worker:
    build:
      context: ./app
      dockerfile: Dockerfile
      target: production
    image: myapp:${VERSION:-latest}
    # 不能設 container_name：有多個副本時名稱會衝突
    restart: unless-stopped
    environment:
      - NODE_ENV=production
      - WORKER_MODE=true
      - DATABASE_URL=postgres://postgres:${DB_PASSWORD}@postgres:5432/myapp
      - REDIS_URL=redis://:${REDIS_PASSWORD}@redis:6379
    volumes:
      - app-logs:/app/logs
    networks:
      - backend
    depends_on:
      - postgres
      - redis
    command: ["node", "dist/worker.js"]
    healthcheck:
      disable: true  # worker 不提供 HTTP，停用映像內建的檢查
    deploy:
      replicas: 2
      resources:
        limits:
          cpus: '1.0'
          memory: 512M

  # 監控 - Prometheus
  prometheus:
    image: prom/prometheus:latest
    container_name: prometheus
    restart: unless-stopped
    ports:
      - "127.0.0.1:9090:9090"  # 沒有登入機制，只綁本機
    volumes:
      - ./monitoring/prometheus:/etc/prometheus:ro
      - prometheus-data:/prometheus
    networks:
      - monitoring
    command:
      - '--config.file=/etc/prometheus/prometheus.yml'
      - '--storage.tsdb.path=/prometheus'
      - '--storage.tsdb.retention.time=30d'

  # 監控 - Grafana
  grafana:
    image: grafana/grafana:latest
    container_name: grafana
    restart: unless-stopped
    ports:
      - "127.0.0.1:3001:3000"
    environment:
      - GF_SECURITY_ADMIN_PASSWORD=${GRAFANA_PASSWORD}
      - GF_USERS_ALLOW_SIGN_UP=false
    volumes:
      - grafana-data:/var/lib/grafana
      - ./monitoring/grafana/provisioning:/etc/grafana/provisioning:ro
    networks:
      - monitoring
    depends_on:
      - prometheus

# ========== 資料卷定義 ==========
volumes:
  postgres-data:
  redis-data:
  app-logs:
  app-uploads:
  nginx-cache:
  nginx-logs:
  prometheus-data:
  grafana-data:

# ========== 網路定義 ==========
networks:
  frontend:
    driver: bridge
    ipam:
      config:
        - subnet: 172.20.0.0/24
  backend:
    driver: bridge
    internal: true
    ipam:
      config:
        - subnet: 172.21.0.0/24
  monitoring:
    driver: bridge
```

### Compose 環境變數管理

**.env 檔案範例**（不要提交到版本控制；密碼請改成隨機值，且避開會破壞連線 URL 的 `@`、`:`、`/`）：

```bash
# 應用版本
VERSION=1.0.0
BUILD_DATE=2023-12-01

# 資料庫設定
DB_PASSWORD=change_me_db
POSTGRES_VERSION=15

# Redis 設定
REDIS_PASSWORD=change_me_redis

# 應用設定
NODE_ENV=production
LOG_LEVEL=info
JWT_SECRET=change_me_jwt

# Grafana 設定
GRAFANA_PASSWORD=change_me_grafana

# 其他設定
TZ=Asia/Taipei
```

### Compose 實用指令

```bash
# 啟動所有服務（背景執行）
docker compose up -d

# 查看服務狀態
docker compose ps

# 查看日誌（即時）
docker compose logs -f

# 查看特定服務日誌
docker compose logs -f web

# 進入服務容器
docker compose exec web sh  # Alpine 映像沒有 bash

# 擴展服務
docker compose up -d --scale worker=3

# 重新建立並啟動
docker compose up -d --build

# 停止並刪除容器與網路（保留資料卷）
docker compose down

# 停止並刪除（包含資料卷）
docker compose down -v

# 驗證配置檔
docker compose config

# 只建立映像
docker compose build

# 拉取所有映像
docker compose pull

# 重啟特定服務
docker compose restart web

# 查看資源使用
docker compose stats
```

## 🔐 容器安全性最佳實踐

### 安全性檢查清單

| 類別 | 檢查項目 | 實施方法 |
|------|----------|----------|
| **基礎映像** | 使用最小化映像 | Alpine, Distroless |
| **漏洞掃描** | 定期掃描映像 | `docker scout cves`, Trivy |
| **非 root 使用者** | 不使用 root 執行 | USER 指令 |
| **金鑰管理** | 不在映像中儲存金鑰 | Docker Secrets |
| **網路隔離** | 最小權限網路 | 自訂網路, 防火牆規則 |
| **資源限制** | 限制CPU和記憶體 | deploy.resources |
| **唯讀檔案系統** | 盡可能使用唯讀 | --read-only |
| **能力限制** | 移除不必要的能力 | --cap-drop |

### 1. 使用非 root 使用者

```dockerfile
# ❌ 不推薦：使用 root 使用者
FROM nginx:alpine
COPY app /usr/share/nginx/html

# ✅ 推薦：改用預設就以非 root 執行的映像
# （官方 nginx 映像直接加 USER 會因為寫不進 /var/cache/nginx 而無法啟動）
FROM nginxinc/nginx-unprivileged:alpine
COPY app /usr/share/nginx/html

# 使用非特權埠
EXPOSE 8080
```

### 2. 最小化映像攻擊面

```dockerfile
# 做法一：使用最小化基礎映像
FROM gcr.io/distroless/nodejs22-debian12

# 做法二：使用 Alpine，並在裝完所有套件後移除套件管理器
FROM node:22-alpine
RUN apk del --no-network apk-tools
```

執行時再搭配唯讀檔案系統：`docker run --read-only --tmpfs /tmp myapp`。

### 3. 金鑰管理

```bash
# Swarm 模式：先建立 secret（從檔案讀取，避免密碼留在 shell 歷史）
docker secret create db_password ./secrets/db_password.txt
```

```yaml
services:
  app:
    image: myapp
    secrets:
      - db_password  # 在容器內讀取 /run/secrets/db_password

secrets:
  db_password:
    external: true  # Swarm：docker stack deploy 使用上面建立的 secret
    # 不用 Swarm 時（docker compose up）改成：
    # file: ./secrets/db_password.txt
```

### 4. 映像掃描

```bash
# 使用 Docker Scout（取代已移除的 docker scan）
docker scout cves myapp:latest

# 使用 Trivy：把映像匯出成檔案再掃描，就不必把 docker.sock 交給掃描器
# （掛載 docker.sock 等於給容器主機的 root 權限）
docker save -o myapp.tar myapp:latest
docker run --rm \
  -v "$PWD":/work:ro \
  aquasec/trivy:0.69.3 \
  image --input /work/myapp.tar
```

### 5. 容器執行階段安全

```bash
# 限制容器能力
docker run --cap-drop=ALL --cap-add=NET_BIND_SERVICE myapp

# 使用安全選項（apparmor 選項只適用於啟用 AppArmor 的 Linux 主機）
docker run \
  --security-opt=no-new-privileges:true \
  --security-opt=apparmor=docker-default \
  myapp

# 唯讀根檔案系統
docker run --read-only --tmpfs /tmp --tmpfs /run myapp

# 資源限制
docker run \
  --memory="512m" \
  --cpus="1.0" \
  --pids-limit=100 \
  myapp
```

## ⚡ 效能優化策略

### 映像大小優化

```mermaid
graph TB
    A[映像優化策略] --> B[選擇精簡基礎映像]
    A --> C[多階段建立]
    A --> D[合併 RUN 指令]
    A --> E[清理快取與臨時檔案]
    A --> F[使用 .dockerignore]

    B --> B1[Alpine、slim<br/>Distroless]
    C --> C1[只保留執行時檔案]
    D --> D1[減少層數<br/>優化快取]
    E --> E1[需與安裝指令<br/>放在同一個 RUN]
    F --> F1[加快建立速度<br/>減少內容]

    style A fill:#4ecdc4
```

### 建立優化技巧

```dockerfile
# BuildKit 自 Docker Engine 23.0 起已是預設建置器，無須再設定
# 以下是三個各自獨立的片段

# 1. 使用快取掛載
FROM golang:1.26-alpine
WORKDIR /src
COPY . .
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    go build -o /app .

# 2. 使用秘密掛載：docker build --secret id=npmrc,src=$HOME/.npmrc .
FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc \
    npm ci

# 3. 並行化建立步驟：互不依賴的階段會同時執行
FROM node:22-alpine AS frontend
WORKDIR /src
COPY frontend/ ./
RUN npm ci && npm run build

FROM golang:1.26-alpine AS backend
WORKDIR /src
COPY backend/ ./
RUN CGO_ENABLED=0 go build -o /server .

FROM alpine:3.22
COPY --from=frontend /src/dist /public
COPY --from=backend /server /server
```

### 容器執行階段優化

```yaml
# docker-compose.yml 效能配置
services:
  app:
    image: myapp:latest
    deploy:
      resources:
        limits:
          cpus: '2.0'
          memory: 2G
        reservations:
          cpus: '1.0'
          memory: 1G
    # 主機網路（省去 NAT，但失去網路隔離；不能與 networks 同時設定）
    network_mode: "host"
    # IPC 模式：允許其他容器共用此容器的 IPC 命名空間
    ipc: "shareable"
    # 日誌配置
    logging:
      driver: "json-file"
      options:
        max-size: "10m"
        max-file: "3"
        compress: "true"
```

### 網路效能優化

```bash
# 1. 使用主機網路（最佳效能）
docker run --network host myapp

# 2. 自訂 MTU（只有整條路徑都支援 jumbo frame 時才設 9000）
docker network create --opt com.docker.network.driver.mtu=9000 mynetwork

# 3. 內部網路：不提供對外連線（隔離用途，不是效能優化）
docker network create --internal mynetwork

# 4. 使用 overlay 網路（Swarm）
docker network create --driver overlay --attachable mynetwork
```

## 🚀 生產環境部署策略

### 部署架構

```mermaid
graph TB
    subgraph "負載平衡層"
        LB[Load Balancer<br/>Nginx/HAProxy]
    end

    subgraph "應用層"
        APP1[App Container 1]
        APP2[App Container 2]
        APP3[App Container 3]
    end

    subgraph "資料層"
        DB[(PostgreSQL<br/>Primary)]
        REDIS[(Redis<br/>Cache)]
        DB2[(PostgreSQL<br/>Replica)]
    end

    subgraph "監控層"
        PROM[Prometheus]
        GRAF[Grafana]
        ALERT[AlertManager]
    end

    LB --> APP1
    LB --> APP2
    LB --> APP3

    APP1 --> DB
    APP2 --> DB
    APP3 --> DB

    APP1 --> REDIS
    APP2 --> REDIS
    APP3 --> REDIS

    DB --> DB2

    PROM --> APP1
    PROM --> APP2
    PROM --> APP3
    PROM --> DB
    PROM --> REDIS

    GRAF --> PROM
    PROM --> ALERT

    style LB fill:#4ecdc4
    style DB fill:#ff6b6b
    style PROM fill:#feca57
```

### 高可用性配置

**應用服務（Docker Swarm）**：下例以 `docker stack deploy -c docker-stack.yml myapp` 部署。`docker compose up` 會採用 `replicas`，但忽略 `update_config`、`rollback_config` 與 `placement`。

```yaml
# docker-stack.yml
services:
  # 應用服務（多實例）
  app:
    image: registry.example.com/myapp:${VERSION}
    deploy:
      replicas: 3
      update_config:
        parallelism: 1
        delay: 10s
        failure_action: rollback
        order: start-first
      rollback_config:
        parallelism: 1
        delay: 5s
      restart_policy:
        condition: on-failure
        delay: 5s
        max_attempts: 3
        window: 120s
      placement:
        constraints:
          - node.role == worker
        preferences:
          - spread: node.labels.zone
    # healthcheck 沿用映像內的 HEALTHCHECK
```

**資料庫（PostgreSQL 主從複製）**：官方 `postgres` 映像沒有「開啟複製」的環境變數，要自己建立複製帳號，再讓從庫以 `pg_basebackup` 取得初始資料。

```bash
#!/bin/bash
# init-replication.sh：只在主庫資料目錄為空時執行一次（先在主機上 chmod +x，否則主庫會啟動失敗）
set -e
psql -v ON_ERROR_STOP=1 -v pw="$REPLICATION_PASSWORD" --username "$POSTGRES_USER" <<'SQL'
CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD :'pw';
SQL
echo "host replication replicator all scram-sha-256" >> "$PGDATA/pg_hba.conf"
```

```yaml
# docker-compose.yml
services:
  postgres-primary:
    image: postgres:17
    environment:
      POSTGRES_PASSWORD: ${DB_PASSWORD:?}
      REPLICATION_PASSWORD: ${REPLICATION_PASSWORD:?}
    volumes:
      - postgres-primary-data:/var/lib/postgresql/data
      - ./init-replication.sh:/docker-entrypoint-initdb.d/init-replication.sh:ro
    healthcheck:
      # 指定 -h：初始化期間的暫時伺服器只聽 Unix socket，不會被誤判為就緒
      test: ["CMD-SHELL", "pg_isready -U postgres -h 127.0.0.1"]
      interval: 5s
      timeout: 3s
      retries: 10

  postgres-replica:
    image: postgres:17
    user: postgres
    environment:
      PGPASSWORD: ${REPLICATION_PASSWORD:?}
    depends_on:
      postgres-primary:
        condition: service_healthy
    volumes:
      - postgres-replica-data:/var/lib/postgresql/data
    command:
      - bash
      - -c
      - |
        if [ ! -s "$$PGDATA/PG_VERSION" ]; then
          # -R 會寫入 standby.signal 與連線設定，啟動後即為唯讀從庫
          pg_basebackup -h postgres-primary -U replicator -D "$$PGDATA" -X stream -R
        fi
        chmod 700 "$$PGDATA"
        exec postgres

volumes:
  postgres-primary-data:
  postgres-replica-data:
```

這只提供資料副本與讀取分流，**主庫故障時不會自動切換**；需要自動容錯移轉時，請用 Patroni 之類的工具或託管資料庫，並把主從放在不同主機。

### 滾動更新策略

```bash
# Docker Swarm 滾動更新
docker service update \
  --image myapp:v2.0 \
  --update-parallelism 1 \
  --update-delay 10s \
  --update-failure-action rollback \
  myapp

# 使用 Compose（會先停舊容器再起新容器，有短暫中斷，不是滾動更新）
docker compose up -d --no-deps --build app

# 藍綠部署
# 1. 部署綠色環境
docker compose -f docker-compose.green.yml up -d

# 2. 測試綠色環境
curl http://green.example.com/health

# 3. 切換流量（更新 Nginx 配置）
docker exec nginx nginx -s reload

# 4. 停止藍色環境
docker compose -f docker-compose.blue.yml down
```

### 監控與日誌

```yaml
# Prometheus 配置
services:
  prometheus:
    image: prom/prometheus:latest
    volumes:
      - ./prometheus.yml:/etc/prometheus/prometheus.yml
    command:
      - '--config.file=/etc/prometheus/prometheus.yml'
      - '--storage.tsdb.retention.time=30d'
    ports:
      - "127.0.0.1:9090:9090"

  # 應用暴露 metrics
  app:
    image: myapp:latest
    environment:
      - METRICS_ENABLED=true
    ports:
      - "3000:3000"
    expose:
      - "9100"  # Metrics 埠：Prometheus 走容器網路抓取，不必發佈到主機

  # Node Exporter
  node-exporter:
    image: prom/node-exporter:latest
    volumes:
      - /proc:/host/proc:ro
      - /sys:/host/sys:ro
      - /:/rootfs:ro
    command:
      - '--path.procfs=/host/proc'
      - '--path.sysfs=/host/sys'
      - '--path.rootfs=/rootfs'
      - '--collector.filesystem.mount-points-exclude=^/(sys|proc|dev|host|etc)($$|/)'

  # cAdvisor（容器監控；/var/run 內含 docker.sock，不要對外公開這個服務）
  cadvisor:
    image: ghcr.io/google/cadvisor:latest
    volumes:
      - /:/rootfs:ro
      - /var/run:/var/run:ro
      - /sys:/sys:ro
      - /var/lib/docker/:/var/lib/docker:ro
    ports:
      - "127.0.0.1:8080:8080"
```

## 🎯 CI/CD 整合實踐

### GitLab CI 範例

```yaml
# .gitlab-ci.yml
stages:
  - test
  - build
  - deploy

variables:
  DOCKER_DRIVER: overlay2
  DOCKER_TLS_CERTDIR: "/certs"
  IMAGE_NAME: ${CI_REGISTRY_IMAGE}:${CI_COMMIT_SHORT_SHA}

# 測試階段
test:
  stage: test
  image: node:22-alpine
  script:
    - npm ci
    - npm run test
    - npm run lint
  coverage: '/Statements\s+:\s+(\d+\.\d+)%/'
  artifacts:
    reports:
      coverage_report:
        coverage_format: cobertura
        path: coverage/cobertura-coverage.xml

# 建立映像
build:
  stage: build
  image: docker:29
  services:
    - docker:29-dind
  before_script:
    - echo "$CI_REGISTRY_PASSWORD" | docker login -u "$CI_REGISTRY_USER" --password-stdin "$CI_REGISTRY"
  script:
    - docker build --pull -t $IMAGE_NAME .
    - docker tag $IMAGE_NAME ${CI_REGISTRY_IMAGE}:latest
    - docker push $IMAGE_NAME
    - docker push ${CI_REGISTRY_IMAGE}:latest
  only:
    - main
    - develop

# 部署到開發環境
# SSH_KNOWN_HOSTS 是事先用 ssh-keyscan 取得並核對過的主機金鑰，存成 CI 變數
deploy-dev:
  stage: deploy
  image: alpine:3.22
  before_script:
    - apk add --no-cache openssh-client
    - eval $(ssh-agent -s)
    - echo "$SSH_PRIVATE_KEY" | tr -d '\r' | ssh-add -
    - mkdir -p ~/.ssh
    - chmod 700 ~/.ssh
    - echo "$SSH_KNOWN_HOSTS" >> ~/.ssh/known_hosts
  script:
    - ssh $DEV_USER@$DEV_SERVER_IP "
        cd /app &&
        docker compose pull app &&
        docker compose up -d app
      "
  environment:
    name: development
    url: https://dev.example.com
  only:
    - develop

# 部署到生產環境
deploy-prod:
  stage: deploy
  image: alpine:3.22
  before_script:
    - apk add --no-cache openssh-client
    - eval $(ssh-agent -s)
    - echo "$SSH_PRIVATE_KEY" | tr -d '\r' | ssh-add -
    - mkdir -p ~/.ssh
    - chmod 700 ~/.ssh
    - echo "$SSH_KNOWN_HOSTS" >> ~/.ssh/known_hosts
  script:
    - ssh $PROD_USER@$PROD_SERVER_IP "
        cd /app &&
        docker compose pull app &&
        docker compose up -d --no-deps app
      "
  environment:
    name: production
    url: https://example.com
  when: manual
  only:
    - main
```

### GitHub Actions 範例

```yaml
# .github/workflows/docker-build.yml
name: Docker Build and Push

on:
  push:
    branches: [main, develop]
    tags: ['v*']  # semver 標籤需要
  pull_request:
    branches: [main]

env:
  REGISTRY: ghcr.io
  IMAGE_NAME: ${{ github.repository }}

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'npm'

      - name: Install dependencies
        run: npm ci

      - name: Run tests
        run: npm test

      - name: Run linter
        run: npm run lint

  build-and-push:
    needs: test
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write

    steps:
      - uses: actions/checkout@v4

      - name: Set up Docker Buildx
        uses: docker/setup-buildx-action@v3

      - name: Log in to Container Registry
        if: github.event_name != 'pull_request'
        uses: docker/login-action@v3
        with:
          registry: ${{ env.REGISTRY }}
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}

      - name: Extract metadata
        id: meta
        uses: docker/metadata-action@v5
        with:
          images: ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}
          tags: |
            type=ref,event=branch
            type=ref,event=pr
            type=semver,pattern={{version}}
            type=semver,pattern={{major}}.{{minor}}
            type=raw,value=latest,enable={{is_default_branch}}
            type=sha

      - name: Build and push
        uses: docker/build-push-action@v6
        with:
          context: .
          push: ${{ github.event_name != 'pull_request' }}  # PR 只驗證能否建立
          tags: ${{ steps.meta.outputs.tags }}
          labels: ${{ steps.meta.outputs.labels }}
          cache-from: type=gha
          cache-to: type=gha,mode=max

  deploy:
    needs: build-and-push
    runs-on: ubuntu-latest
    if: github.ref == 'refs/heads/main'

    steps:
      - name: Deploy to production
        uses: appleboy/ssh-action@v1
        with:
          host: ${{ secrets.PROD_HOST }}
          username: ${{ secrets.PROD_USER }}
          key: ${{ secrets.SSH_PRIVATE_KEY }}
          script: |
            cd /app
            docker compose pull
            docker compose up -d --no-deps app
            docker image prune -f
```

## 📊 總結與最佳實踐清單

### Docker 最佳實踐檢查清單

#### 📝 開發階段

- [ ] 使用 .dockerignore 排除不必要的檔案
- [ ] 利用建立快取優化建立速度
- [ ] 使用 Bind Mount 實現程式碼熱重載
- [ ] 為映像新增明確的標籤版本
- [ ] 使用 Docker Compose 管理多容器應用

#### 🏗️ 映像建立

- [ ] 選擇最小化的基礎映像（Alpine, Distroless）
- [ ] 使用多階段建立減少映像大小
- [ ] 合併 RUN 指令減少層數
- [ ] 在每個 RUN 末尾清理快取和臨時檔案
- [ ] 先複製相依套件清單，再複製原始碼（快取優化）
- [ ] 使用非 root 使用者執行容器
- [ ] 新增健康檢查（HEALTHCHECK）
- [ ] 使用 LABEL 新增元資料

#### 🔐 安全性

- [ ] 定期掃描映像漏洞
- [ ] 不在映像中儲存敏感資訊
- [ ] 使用 Docker Secrets 管理金鑰
- [ ] 限制容器能力（--cap-drop）
- [ ] 使用唯讀檔案系統
- [ ] 設定資源限制（CPU、記憶體）
- [ ] 使用官方或可信的基礎映像
- [ ] 定期更新基礎映像

#### 🌐 網路配置

- [ ] 使用自訂網路替代預設 bridge
- [ ] 為服務設定有意義的網路別名
- [ ] 後端服務使用內部網路（internal）
- [ ] 最小化暴露的埠
- [ ] 使用反向代理（Nginx, Traefik）

#### 💾 資料管理

- [ ] 使用 Volume 而非 Bind Mount 持久化資料
- [ ] 為 Volume 使用有意義的命名
- [ ] 定期備份重要資料
- [ ] 避免在容器內儲存狀態
- [ ] 使用外部儲存服務（S3, NFS）

#### 🚀 生產部署

- [ ] 設定容器重啟策略（restart: unless-stopped）
- [ ] 實作健康檢查和就緒探測
- [ ] 配置日誌輪替避免磁碟填滿
- [ ] 使用滾動更新策略
- [ ] 準備回滾方案
- [ ] 實作監控和告警（Prometheus, Grafana）
- [ ] 設定資源限制和預留
- [ ] 文件化部署流程

#### 📊 監控與維護

- [ ] 收集並分析容器日誌
- [ ] 監控容器資源使用（CPU、記憶體、網路）
- [ ] 設定關鍵指標告警
- [ ] 定期清理未使用的映像和容器
- [ ] 追蹤映像大小變化
- [ ] 測試災難恢復流程

### 常見錯誤與解決方案

| 問題 | 原因 | 解決方案 |
|------|------|----------|
| **映像太大** | 包含不必要的檔案和工具 | 使用多階段建立、Alpine 映像 |
| **建立緩慢** | 沒有優化快取層 | 調整 Dockerfile 指令順序 |
| **容器無法啟動** | 權限或依賴問題 | 檢查日誌、使用健康檢查 |
| **資料遺失** | 未使用 Volume | 使用 Volume 持久化資料 |
| **網路連接失敗** | 網路配置錯誤 | 檢查網路設定和防火牆 |
| **效能不佳** | 資源限制不當 | 調整 CPU、記憶體限制 |
| **安全漏洞** | 使用過時映像 | 定期更新和掃描映像 |

### 學習資源推薦

**官方文件**
- [Docker 官方文件](https://docs.docker.com/)
- [Docker Hub](https://hub.docker.com/)
- [Docker Compose 文件](https://docs.docker.com/compose/)

**進階學習**
- Docker 認證考試（DCA）
- Kubernetes（容器編排）
- Docker Swarm（叢集管理）
- Helm（Kubernetes 套件管理）

**社群與工具**
- Docker Community Forums
- GitHub Docker 範例專案
- Play with Docker（線上實驗環境）
- Portainer（容器管理 UI）
