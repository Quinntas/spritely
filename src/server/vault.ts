/** Keys and sign-ins are encrypted on disk (AES-256-GCM), as in cucabot. */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./db.ts";

const loadKey = (): Buffer => {
  const given = process.env.SPRITELY_KEY;
  if (given) return createHash("sha256").update(given).digest();
  const file = join(DATA_DIR, "vault.key");
  if (!existsSync(file)) {
    writeFileSync(file, randomBytes(32).toString("base64"), { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  return Buffer.from(readFileSync(file, "utf8"), "base64");
};
const key = loadKey();

export const seal = (text: string): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return `v1:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")}`;
};

export const open = (sealed: string): string => {
  const [version, payload] = sealed.split(":", 2);
  if (version !== "v1" || !payload) throw new Error("Unknown secret format");
  const bytes = Buffer.from(payload, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
};
