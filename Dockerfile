# =============================================================================
# KAZA / Kaabo — image de production (Next.js standalone) pour AWS EC2.
#   docker build --build-arg SITE_URL=https://kaza.example -t kaza-web .
# =============================================================================

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:22-bookworm-slim AS build
WORKDIR /app
ARG SITE_URL
# Les variables NEXT_PUBLIC_* sont figées dans le bundle au build.
ENV NEXT_PUBLIC_SITE_URL=${SITE_URL} \
    NEXT_PUBLIC_APP_URL=${SITE_URL} \
    NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS run
WORKDIR /app
# ffmpeg/ffprobe : lecture des vidéos d'annonce (vérification anti-fraude).
RUN apt-get update   && apt-get install -y --no-install-recommends ffmpeg   && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
