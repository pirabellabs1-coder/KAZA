// Génère le code TOTP courant (RFC 6238, SHA-1, 30 s, 6 chiffres) pour les
// tests e2e de la double authentification.
//   node tests/e2e/totp.mjs <SECRET_BASE32>
import { createHmac } from "node:crypto";

const secret = (process.argv[2] ?? process.env.E2E_TOTP_SECRET ?? "").replace(/=+$/, "").toUpperCase();
if (!secret) {
  console.error("Usage : node tests/e2e/totp.mjs <SECRET_BASE32>");
  process.exit(1);
}

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
let bits = "";
for (const c of secret) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));

const counter = Buffer.alloc(8);
counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30)));
const h = createHmac("sha1", key).update(counter).digest();
const o = h[h.length - 1] & 0xf;
const code = ((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
console.log(code);
