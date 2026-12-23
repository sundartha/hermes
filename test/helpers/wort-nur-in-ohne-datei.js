import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

import hermesRegeln from "../../tools/eslint-rules/index.js";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const WORT_NUR_IN = "hermes/wort-nur-in";
const eslint = new ESLint({ cwd: WURZEL });

export async function wortNurInOhneDatei(datei, quelltext) {
  const filePath = resolve(WURZEL, datei);
  const { rules } = await eslint.calculateConfigForFile(filePath);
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
  const [ergebnis] = await nurDieseRegel.lintText(quelltext, { filePath });
  return ergebnis.messages;
}
