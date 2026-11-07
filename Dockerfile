# The web app as static files behind nginx. The build stage runs on the builder's own arch: its output is platform-independent.
FROM --platform=$BUILDPLATFORM node:22-slim AS build
WORKDIR /app
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:alpine
# nginx's mime.types has no entry for the PWA manifest
COPY <<EOF /etc/nginx/conf.d/mime.conf
types { application/manifest+json webmanifest; }
EOF
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
