FROM node:22.22.0-alpine@sha256:e4bf2a82ad0a4037d28035ae71529873c069b13eb0455466ae0bc13363826e34 AS build
WORKDIR /app
COPY web/package*.json ./
RUN npm ci
COPY web/tsconfig.json ./
COPY web/src/ ./src/
RUN npm run build

FROM caddy:2.10.2-alpine@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d
COPY web/index.html /srv/watch/index.html
COPY web/style.css web/meet-launcher.js /srv/watch/_watch/
COPY --from=build /app/dist/ /srv/watch/_watch/
