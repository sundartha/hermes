import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufPostgresBisAustritt } from "../anrufe/hermes-mit-postgres.js";

const BAD_URL = "postgres://baduser:s3cretpass@127.0.0.1:1/nodb";

test("T-P0-06: Postgres-Speicher + unreachable DATABASE_URL -> exit(1), secret-frei", async () => {
  const { code, output: out } = await starteHermesAufPostgresBisAustritt(BAD_URL, {
    SESSION_SECRET: "x",
    PORT: "0",
  });
  assert.equal(code, 1, `erwartet exit 1, Output:\n${out}`);
  assert.match(out, /\[store\]/, "klare Store-Diagnose erwartet");
  assert.ok(!out.includes(BAD_URL), `Connection-String darf NICHT im Log stehen:\n${out}`);
  assert.ok(!out.includes("s3cretpass"), `Passwort darf NICHT im Log stehen:\n${out}`);
});
