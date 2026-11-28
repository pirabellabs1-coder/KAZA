#!/usr/bin/env bash
# Construit l'image KAZA sur l'instance EC2 elle-même (repli quand CodeBuild
# n'est pas disponible, ex. plan gratuit AWS). Exécuté en root via SSM.
#   SOURCE_S3=s3://bucket/build/source-XXX.zip SITE_URL=https://... TAG=XXX ./build-on-host.sh
set -euo pipefail
: "${SOURCE_S3:?}" "${SITE_URL:?}" "${TAG:?}"

# Swap temporaire supplémentaire (build Next.js gourmand en mémoire)
if [ ! -f /swapfile2 ]; then
  dd if=/dev/zero of=/swapfile2 bs=1M count=3072 status=none
  chmod 600 /swapfile2 && mkswap /swapfile2 >/dev/null
fi
swapon /swapfile2 2>/dev/null || true

# L'application reste en ligne pendant le build (pas de coupure) : la swap
# supplémentaire absorbe le pic mémoire. Build en priorité basse.
rm -rf /opt/kaza-build && mkdir -p /opt/kaza-build && cd /opt/kaza-build
aws s3 cp "$SOURCE_S3" source.zip --only-show-errors
python3 -m zipfile -e source.zip src
cd src
DOCKER_BUILDKIT=1 nice -n 10 docker build --build-arg SITE_URL="$SITE_URL" -t "kaza-web:$TAG" -t kaza-web:latest .
cd / && rm -rf /opt/kaza-build
swapoff /swapfile2 || true
docker builder prune -af --filter "until=24h" >/dev/null || true
echo "Image construite : kaza-web:$TAG"
