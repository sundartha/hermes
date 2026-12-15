import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const SPERRDATEI = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8"));
const TYPEN_NODE_HAUPTVERSION = 22;

const MINDESTSTAND = [
  ["@types/node", "22.20.7"],
  ["dependency-cruiser", "18.9.0"],
  ["eslint", "10.16.0"],
  ["eslint-plugin-sonarjs", "4.2.3"],
  ["globals", "17.15.0"],
  ["prettier", "3.10.2"],
  ["squawk-cli", "2.74.0"],
  ["typescript-eslint", "8.74.0"],
  ["dotenv", "18.0.10"],
  ["eslint-plugin-unicorn", "80.0.0"],
  ["@modelcontextprotocol/sdk", "1.32.2"],
  ["jose", "6.2.19"],
  ["nodemailer", "10.6.3"],
  ["pg-boss", "12.40.1"],
  ["ws", "8.23.1"],
];

function installierteVersion(paket) {
  const eintrag = SPERRDATEI.packages[`node_modules/${paket}`];
  assert.ok(eintrag, `${paket} steht in package-lock.json`);
  return eintrag.version;
}

function teile(version) {
  const [ohneVorabkennung] = version.split("-");
  return ohneVorabkennung.split(".").map(Number);
}

function mindestens(version, untergrenze) {
  const ist = teile(version);
  const soll = teile(untergrenze);
  for (let stelle = 0; stelle < soll.length; stelle += 1) {
    if (ist[stelle] !== soll[stelle]) return ist[stelle] > soll[stelle];
  }
  return true;
}

for (const [paket, untergrenze] of MINDESTSTAND) {
  test(`${paket} steht in package-lock.json mindestens auf ${untergrenze}`, () => {
    const version = installierteVersion(paket);
    assert.ok(mindestens(version, untergrenze), `${paket} soll mindestens ${untergrenze} sein, ist ${version}`);
  });
}

test("@types/node bleibt in der Hauptversion 22", () => {
  const [hauptversion] = teile(installierteVersion("@types/node"));
  assert.equal(hauptversion, TYPEN_NODE_HAUPTVERSION, "@types/node soll in der Hauptversion 22 bleiben");
});
