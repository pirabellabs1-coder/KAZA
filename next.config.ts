import path from "node:path";

import type { NextConfig } from "next";

// Racine explicite : un autre package-lock.json existe plus haut sur le poste
// de dev, ce qui fausserait la détection (et le traçage de la sortie standalone).
const projectRoot = path.resolve(__dirname);

const nextConfig: NextConfig = {
  // Image Docker minimale (déploiement AWS EC2) : serveur Node autonome.
  output: "standalone",
  poweredByHeader: false,
  outputFileTracingRoot: projectRoot,
  turbopack: { root: projectRoot },
  // Les uploads photo passent par une server action (FormData). Défaut Next =
  // 1 Mo ; on monte à 12 Mo pour accepter des photos jusqu'à 10 Mo.
  experimental: {
    serverActions: {
      bodySizeLimit: "12mb",
    },
  },
  // Le build échoue désormais sur toute erreur TypeScript (0 erreur au
  // passage sur AWS ; `npx tsc --noEmit` en CI).
  images: {
    remotePatterns: [
      {
        // Médias publics (avatars, photos d'annonces) : uniquement la
        // distribution CloudFront de KAZA (pas tout *.cloudfront.net, sinon
        // l'optimiseur d'images deviendrait un proxy ouvert).
        protocol: "https",
        hostname: process.env.MEDIA_HOSTNAME ?? "do9xhe0268t59.cloudfront.net",
      },
      {
        protocol: "https",
        hostname: "picsum.photos",
      },
      {
        protocol: "https",
        hostname: "fastly.picsum.photos",
      },
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
      {
        protocol: "https",
        hostname: "ui-avatars.com",
      },
    ],
  },
};

export default nextConfig;
