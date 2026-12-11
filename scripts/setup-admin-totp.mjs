#!/usr/bin/env node
import crypto from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function encodeBase32(buf) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < buf.length; i++) {
    value = (value << 8) | buf[i];
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

const secret = encodeBase32(crypto.randomBytes(20));
const issuer = encodeURIComponent("MBA Grade Tracker");
const account = encodeURIComponent(process.env.ADMIN_USERNAME || "admin");
const uri = `otpauth://totp/${issuer}:${account}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;

console.log("\nAdd these server-only environment variables (Vercel & .env.local):");
console.log(`ADMIN_TOTP_SECRET=${secret}`);
console.log("REQUIRE_ADMIN_TOTP=1\n");
console.log("Import this URI into Google Authenticator / 1Password / Apple Passwords:");
console.log(`${uri}\n`);
