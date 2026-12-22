import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

import hermesRegeln from "../../tools/eslint-rules/index.js";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });
const FRUEHERER_ORT = "src/anrufe/start/anrufstart.ts";
const WORT_NUR_IN = "hermes/wort-nur-in";

async function meldungen(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  return ergebnis.messages.filter((meldung) => meldung.ruleId === "hermes/wort-nur-in" && meldung.message.startsWith("anrufsprache:"));
}

async function meldungenOhneDatei(datei, quelltext) {
  const { rules } = await eslint.calculateConfigForFile(resolve(WURZEL, datei));
  const nurDieseRegel = new ESLint({
    cwd: WURZEL,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.ts"],
        plugins: { hermes: hermesRegeln },
        languageOptions: { parser: tseslint.parser },
        rules: { [WORT_NUR_IN]: rules[WORT_NUR_IN] },
      },
    ],
  });
  const [ergebnis] = await nurDieseRegel.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  return ergebnis.messages.filter((meldung) => meldung.ruleId === WORT_NUR_IN && meldung.message.startsWith("anrufsprache:"));
}

const VERSTOESSE = [
  'import { localeFor } from "./i18n/locales.ts";\n',
  "export const a = (call) => localeFor(call.language);\n",
  "export const sprachtexteFuer = localeFor;\n",
  "const x = localeFor;\nexport { x };\n",
];

for (const quelltext of VERSTOESSE) {
  test(`anrufsprache: außerhalb der Liste rot (${quelltext.trim().replaceAll("\n", " ")})`, async () => {
    const gefunden = await meldungen("src/probe-sprache.js", quelltext);
    assert.ok(gefunden.length >= 1);
    assert.match(gefunden[0].message, /^anrufsprache: .*src\/begriffe\/anrufstart\.ts/);
  });

  test(`anrufsprache: in anrufstart.ts und unter src/i18n grün (${quelltext.trim().replaceAll("\n", " ")})`, async () => {
    assert.deepEqual(await meldungen("src/begriffe/anrufstart.ts", quelltext), []);
    assert.deepEqual(await meldungen("src/i18n/kundentext.ts", quelltext), []);
  });
}

test(`anrufsprache: am früheren Ort ${FRUEHERER_ORT} rot`, async () => {
  const gefunden = await meldungenOhneDatei(FRUEHERER_ORT, VERSTOESSE[1]);
  assert.equal(gefunden.length, 1, `${FRUEHERER_ORT} darf die Anrufsprache nicht mehr selbst lesen, ESLint meldet dort anrufsprache`);
});

const MANDANTENSPRACHE = [
  "src/mcp-no-tenant.js",
  "src/mcp/anruf-ergebnis.ts",
  "src/mcp/kontext.ts",
  "src/self-service-routes.js",
  "src/store/greeting-notice-migration.js",
  "src/telephony/outbound-gates.ts",
];

for (const datei of MANDANTENSPRACHE) {
  test(`anrufsprache: ${datei} liest die Mandantensprache und bleibt in der Liste grün`, async () => {
    assert.deepEqual(await meldungen(datei, VERSTOESSE[1]), []);
  });
}

test("anrufsprache: src hat keinen Leser der Anrufsprache außerhalb von kundentext und anrufstart.ts", async () => {
  const ergebnisse = await eslint.lintFiles(["src/claude.js", "src/elevenlabs/*.{js,ts}", "src/routes/*.{js,ts}", "src/telephony/*.{js,ts}", "src/consult/*.{js,ts}", "src/research/*.{js,ts}", "src/mcp/*.{js,ts}"]);
  const treffer = ergebnisse.flatMap((ergebnis) => ergebnis.messages.filter((m) => m.ruleId === "hermes/wort-nur-in" && m.message.startsWith("anrufsprache:")).map((m) => `${ergebnis.filePath}:${m.line}`));
  assert.deepEqual(treffer, []);
});

test("anrufsprache: ein Alias auf localeFor unter anderem Namen bleibt rot", async () => {
  const gefunden = await meldungen("src/probe-alias.js", "const sprachwahlFuer = localeFor;\nexport { sprachwahlFuer };\n");
  assert.equal(gefunden.length, 1);
});
