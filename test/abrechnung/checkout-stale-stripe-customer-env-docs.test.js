import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ENV_EXAMPLE = path.join(REPO_ROOT, ".env.example");
const VAR_NAME = "STRIPE_CUSTOMER_RETRY_DELAY_MS";

test(".env.example dokumentiert STRIPE_CUSTOMER_RETRY_DELAY_MS", () => {
  const envExample = fs.readFileSync(ENV_EXAMPLE, "utf8");
  assert.ok(
    new RegExp(`^${VAR_NAME}=`, "m").test(envExample),
    `${VAR_NAME} fehlt in .env.example`,
  );
});
