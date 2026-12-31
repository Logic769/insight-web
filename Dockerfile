# 前端生产镜像：Vite 构建产物 + Nginx（Gzip / 静态缓存 / SPA history / HTTPS）
FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS build

ARG VITE_API_BASE_URL=/api
ARG VITE_BASE=/
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL \
    VITE_BASE=$VITE_BASE

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# 自签证书只在演示环境使用；生产环境请把正式证书挂载到 /etc/nginx/certs 覆盖它
FROM nginx:1.27-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10 AS certs
RUN apk add --no-cache openssl \
 && mkdir -p /certs \
 && openssl req -x509 -nodes -newkey rsa:2048 -days 825 \
      -keyout /certs/privkey.pem \
      -out /certs/fullchain.pem \
      -subj "/CN=localhost" \
      -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"

FROM nginx:1.27-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10

COPY deploy/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=certs /certs /etc/nginx/certs
COPY --from=build /app/dist /usr/share/nginx/html
# 同一份产物再放一份到 /insight/，让反向隧道保留子路径时也能命中静态文件。
COPY --from=build /app/dist /usr/share/nginx/html/insight

EXPOSE 80 443
