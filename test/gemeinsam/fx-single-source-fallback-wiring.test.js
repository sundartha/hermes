import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { BASE_ENV, ROOT } from "../helpers.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";

const KURSE_LESEN = `
const { config } = await import("./src/config.ts");
process.stdout.write(JSON.stringify({ usdToEur: config.llm.usdToEur, providerToBucketRateMicro: config.billing.providerToBucketRateMicro }));
`;

test("Ohne gesetzten Kurs rechnet Hermes KI-Kosten und Anbieterkosten mit demselben Kurs, 0,92 Euro je Dollar", () => {
  const ausgabe = execFileSync(process.execPath, ["--input-type=module", "-e", KURSE_LESEN], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, PROVIDER_TO_BUCKET_RATE_MICRO: undefined, NODE_ENV: "test" }),
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(ausgabe), { usdToEur: 0.92, providerToBucketRateMicro: 920000 });
});
