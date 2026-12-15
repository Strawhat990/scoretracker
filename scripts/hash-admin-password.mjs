#!/usr/bin/env node
import crypto from "crypto";
import readline from "readline";

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 32, SCRYPT_PARAMS).toString("hex");
  return `scrypt:${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}:${salt}:${derived}`;
}

function readHidden(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const origWrite = rl._writeToOutput;
    rl._writeToOutput = function (str) {
      if (str.includes(prompt)) origWrite.call(rl, prompt);
    };
    rl.question(prompt, (ans) => {
      rl.close();
      process.stdout.write("\n");
      resolve(ans);
    });
  });
}

async function main() {
  let password = "";
  if (process.stdin.isTTY) {
    password = await readHidden("Enter new admin password (min 14 chars): ");
    const confirm = await readHidden("Confirm admin password: ");
    if (password !== confirm) {
      console.error("Passwords do not match.");
      process.exit(1);
    }
  } else {
    password = await new Promise((resolve) => {
      let buf = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (d) => (buf += d));
      process.stdin.on("end", () => resolve(buf.replace(/\r?\n$/, "")));
    });
  }

  if (!password || password.length < 14) {
    console.error("Password must be at least 14 characters.");
    process.exit(1);
  }

  console.log(hashPassword(password));
}

main();
