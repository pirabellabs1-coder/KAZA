#!/bin/bash
# Initialisation de l'instance EC2 KAZA (Amazon Linux 2023) — exécuté une fois au boot.
set -euxo pipefail

dnf -y update
dnf -y install docker cronie jq
dnf -y install postgresql17 || dnf -y install postgresql16
systemctl enable --now docker crond

# Plugin docker compose
mkdir -p /usr/local/lib/docker/cli-plugins
curl -fsSL "https://github.com/docker/compose/releases/download/v2.40.3/docker-compose-linux-x86_64" \
  -o /usr/local/lib/docker/cli-plugins/docker-compose
chmod +x /usr/local/lib/docker/cli-plugins/docker-compose

# Swap 2 Go (t3.small = 2 Go de RAM)
if [ ! -f /swapfile ]; then
  dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

mkdir -p /opt/kaza
# Bundle CA RDS (connexion TLS vérifiée à la base)
curl -fsSL https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem -o /opt/kaza/rds-ca.pem
