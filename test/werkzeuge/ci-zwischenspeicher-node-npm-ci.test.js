import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

import { laufBefunde } from "../../tools/freigabe.mjs";

const WURZEL = resolve(import.meta.dirname, "../..");
const AKTION_PFAD = ".github/actions/node-npm-ci/action.yml";
const AKTION_TEXT = readFileSync(resolve(WURZEL, AKTION_PFAD), "utf8");
const AKTION_AUF_MASTER = readFileSync(resolve(WURZEL, "test/helpers/node-npm-ci-ohne-zwischenspeicher.yml"), "utf8");
const CI = parse(readFileSync(resolve(WURZEL, ".github/workflows/ci.yml"), "utf8"));
const SCHRITTE = parse(AKTION_TEXT).runs?.steps ?? [];
const WURZEL_ZIEL = { pfad: "node_modules", sperrdatei: "hashFiles('package-lock.json')", web: false };
const WEB_ZIEL = { pfad: "apps/web/node_modules", sperrdatei: "hashFiles('apps/web/package-lock.json')", web: true };
const HERSTELLEN = /^actions\/cache\/restore@[0-9a-f]{40}$/;
const SPEICHERN = /^actions\/cache\/save@[0-9a-f]{40}$/;
const TREFFER = "true";
const FEHLTREFFER = "";
const KOPF = "a".repeat(40);
const JETZT = Date.parse("2026-12-07T12:00:00Z");
const LANGE_HER = new Date(JETZT - 400 * 86_400_000).toISOString();

function ausdruck(wert) {
  return String(wert ?? "").trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1").trim();
}

function auswerten(bedingung, kontext) {
  const funktionen = { always: () => true, success: () => true, failure: () => false, cancelled: () => false };
  const nachschlagen = (pfad) => pfad.split(".").reduce((wert, teil) => (wert === undefined || wert === null ? undefined : wert[teil]), kontext) ?? "";
  const js = ausdruck(bedingung)
    .split(/('[^']*')/)
    .map((teil, index) => (index % 2 ? teil : teil.replace(/\b(?:inputs|steps|runner|github|env)(?:\.[A-Za-z0-9_-]+)+/g, (pfad) => `nachschlagen(${JSON.stringify(pfad)})`).replace(/([!=])=/g, "$1==")))
    .join("");
  return Boolean(new Function("nachschlagen", ...Object.keys(funktionen), `return ${js};`)(nachschlagen, ...Object.values(funktionen)));
}

function istHerstellen(schritt, ziel) {
  return HERSTELLEN.test(String(schritt.uses ?? "")) && String(schritt.with?.path ?? "").trim() === ziel.pfad;
}

function istSpeichern(schritt, ziel) {
  return SPEICHERN.test(String(schritt.uses ?? "")) && String(schritt.with?.path ?? "").trim() === ziel.pfad;
}

function istInstallation(schritt, ziel) {
  const lauf = String(schritt.run ?? "");
  if (!/\bnpm ci\b/.test(lauf)) return false;
  const fuerWeb = lauf.includes("apps/web") || schritt["working-directory"] === "apps/web";
  return fuerWeb === ziel.web;
}

function schluesselVon(ziel) {
  const herstellen = SCHRITTE.find((schritt) => istHerstellen(schritt, ziel));
  assert.ok(herstellen, `Die Hilfe node-npm-ci stellt ${ziel.pfad} über actions/cache/restore (per SHA gepinnt) aus dem Zwischenspeicher her`);
  return { herstellen, schluessel: String(herstellen.with?.key ?? "") };
}

function ausgaben(treffer) {
  const steps = {};
  for (const ziel of [WURZEL_ZIEL, WEB_ZIEL]) {
    const herstellen = SCHRITTE.find((schritt) => istHerstellen(schritt, ziel));
    if (herstellen?.id) steps[herstellen.id] = { outputs: { "cache-hit": treffer[ziel.pfad], "cache-primary-key": String(herstellen.with?.key ?? ""), "cache-matched-key": treffer[ziel.pfad] === TREFFER ? String(herstellen.with?.key ?? "") : "" } };
  }
  return steps;
}

function laufendeSchritte({ web, treffer }) {
  const kontext = { inputs: { web: web ? "true" : "false", "node-version": "22" }, steps: ausgaben(treffer), runner: { os: "Linux", arch: "X64" } };
  return SCHRITTE.filter((schritt) => schritt.if === undefined || auswerten(schritt.if, kontext));
}

function nodeVersionsSchritt() {
  const schritt = SCHRITTE.find((eintrag) => /\bnode --version\b/.test(String(eintrag.run ?? "")) && eintrag.id);
  assert.ok(schritt, "Ein Schritt mit id liest die eingerichtete Node-Version mit node --version");
  return schritt;
}

function nimmtNodeVersion(schluessel) {
  const { id } = nodeVersionsSchritt();
  return new RegExp(`\\bsteps\\.${id}\\.outputs\\.[A-Za-z0-9_-]+`).test(schluessel);
}

function speichertMitSchluessel(speichern, herstellen, schluessel) {
  const key = String(speichern.with?.key ?? "");
  return key === schluessel || (herstellen.id !== undefined && key.replace(/\s/g, "") === `\${{steps.${herstellen.id}.outputs.cache-primary-key}}`);
}

function pruefeSchluessel(ziel) {
  const { herstellen, schluessel } = schluesselVon(ziel);
  assert.match(schluessel, /\brunner\.os\b/, `Der Schlüssel für ${ziel.pfad} enthält das Betriebssystem`);
  assert.match(schluessel, /\brunner\.arch\b/, `Der Schlüssel für ${ziel.pfad} enthält die Prozessorart`);
  assert.ok(schluessel.includes(ziel.sperrdatei), `Der Schlüssel für ${ziel.pfad} enthält ${ziel.sperrdatei}`);
  assert.ok(nimmtNodeVersion(schluessel), `Der Schlüssel für ${ziel.pfad} enthält die Ausgabe von node --version`);
  assert.equal(herstellen.with?.["restore-keys"], undefined, `${ziel.pfad}: keine Teiltreffer, restore-keys fehlen`);
  const reihenfolge = [nodeVersionsSchritt(), herstellen].map((schritt) => SCHRITTE.indexOf(schritt));
  const einrichten = SCHRITTE.findIndex((schritt) => String(schritt.uses ?? "").startsWith("actions/setup-node@"));
  assert.ok(einrichten < reihenfolge[0] && reihenfolge[0] < reihenfolge[1], "Erst Node einrichten, dann node --version, dann aus dem Zwischenspeicher herstellen");
}

function pruefeTreffer(ziel) {
  for (const web of ziel.web ? [true] : [true, false]) {
    const laufend = laufendeSchritte({ web, treffer: { [WURZEL_ZIEL.pfad]: TREFFER, [WEB_ZIEL.pfad]: TREFFER } });
    assert.ok(laufend.some((schritt) => istHerstellen(schritt, ziel)), `${ziel.pfad} wird aus dem Zwischenspeicher hergestellt (web: ${web})`);
    assert.ok(!laufend.some((schritt) => istInstallation(schritt, ziel)), `Bei einem Treffer für ${ziel.pfad} läuft npm ci nicht (web: ${web})`);
    assert.ok(!laufend.some((schritt) => istSpeichern(schritt, ziel)), `Bei einem Treffer für ${ziel.pfad} wird nichts gespeichert (web: ${web})`);
  }
}

function pruefeFehltreffer(ziel) {
  for (const web of ziel.web ? [true] : [true, false]) {
    const laufend = laufendeSchritte({ web, treffer: { [WURZEL_ZIEL.pfad]: FEHLTREFFER, [WEB_ZIEL.pfad]: FEHLTREFFER } });
    const installation = laufend.findIndex((schritt) => istInstallation(schritt, ziel));
    assert.ok(installation >= 0, `Bei einem Fehltreffer für ${ziel.pfad} läuft npm ci (web: ${web})`);
    assert.match(laufend[installation].run, /\bnpm ci --ignore-scripts\b/, `${ziel.pfad}: npm ci läuft ohne Paket-Skripte wie heute`);
    const danach = laufend[installation + 1];
    const { herstellen, schluessel } = schluesselVon(ziel);
    assert.ok(danach && istSpeichern(danach, ziel), `Direkt nach npm ci wird ${ziel.pfad} gespeichert, auch wenn später ein Schritt des Jobs rot wird (web: ${web})`);
    assert.ok(speichertMitSchluessel(danach, herstellen, schluessel), `${ziel.pfad} wird unter genau dem Schlüssel des Herstellens gespeichert`);
    const vorher = laufend.findIndex((schritt) => istHerstellen(schritt, ziel));
    assert.ok(vorher >= 0 && vorher < installation, `${ziel.pfad} wird vor npm ci aus dem Zwischenspeicher versucht`);
  }
}

test("Kriterium 1: node_modules kommt bei einem Treffer zum Schlüssel aus Betriebssystem, Prozessorart, node --version und package-lock.json aus dem Zwischenspeicher, npm ci läuft dann nicht", () => {
  pruefeSchluessel(WURZEL_ZIEL);
  pruefeTreffer(WURZEL_ZIEL);
});

test("Kriterium 2: bei einem Fehltreffer läuft npm ci --ignore-scripts und node_modules wird direkt danach unter diesem Schlüssel gespeichert", () => {
  pruefeFehltreffer(WURZEL_ZIEL);
});

test("Kriterium 3: mit web true gilt der Zwischenspeicher getrennt für apps/web/node_modules mit apps/web/package-lock.json", () => {
  pruefeSchluessel(WEB_ZIEL);
  assert.notEqual(schluesselVon(WEB_ZIEL).schluessel, schluesselVon(WURZEL_ZIEL).schluessel, "apps/web hat einen eigenen Schlüssel");
  pruefeTreffer(WEB_ZIEL);
  pruefeFehltreffer(WEB_ZIEL);
  const gemischt = laufendeSchritte({ web: true, treffer: { [WURZEL_ZIEL.pfad]: TREFFER, [WEB_ZIEL.pfad]: FEHLTREFFER } });
  assert.ok(!gemischt.some((schritt) => istInstallation(schritt, WURZEL_ZIEL)), "Treffer für node_modules: kein npm ci im Wurzelordner, auch wenn apps/web fehlt");
  assert.ok(gemischt.some((schritt) => istInstallation(schritt, WEB_ZIEL)), "Fehltreffer für apps/web: npm ci für apps/web läuft, auch wenn node_modules da ist");
});

test("Kriterium 3: mit web false wird apps/web weder hergestellt noch installiert noch gespeichert", () => {
  schluesselVon(WURZEL_ZIEL);
  for (const treffer of [TREFFER, FEHLTREFFER]) {
    const laufend = laufendeSchritte({ web: false, treffer: { [WURZEL_ZIEL.pfad]: treffer, [WEB_ZIEL.pfad]: treffer } });
    const webSchritte = laufend.filter((schritt) => istHerstellen(schritt, WEB_ZIEL) || istSpeichern(schritt, WEB_ZIEL) || istInstallation(schritt, WEB_ZIEL));
    assert.deepEqual(webSchritte, [], `web false: kein Schritt für apps/web (Zwischenspeicher ${treffer === TREFFER ? "Treffer" : "Fehltreffer"})`);
  }
});

test("Kriterium 4: kein Job in ci.yml ruft npm ci außerhalb der Hilfe node-npm-ci auf", () => {
  for (const [name, job] of Object.entries(CI.jobs)) {
    for (const schritt of job.steps ?? []) {
      assert.doesNotMatch(String(schritt.run ?? ""), /\bnpm ci\b/, `Job ${name}, Schritt „${schritt.name}“ ruft npm ci selbst auf`);
    }
  }
});

function freigabeLauf(basisAktion, kopfAktion) {
  const pull = { number: 7601, head: { sha: KOPF, ref: "dependabot/github_actions/actions/cache-4" }, base: { ref: "master" }, title: "Bump actions/cache", user: { login: "dependabot[bot]" }, labels: [] };
  const staende = { basis: { ".nvmrc": "22.23.5\n", [AKTION_PFAD]: basisAktion }, kopf: { ".nvmrc": "22.23.5\n", [AKTION_PFAD]: kopfAktion } };
  const quellen = {
    veroeffentlicht: async () => LANGE_HER,
    kopfGepusht: async () => LANGE_HER,
    ersterFix: async () => false,
    nodeLtsSeit: async () => "2025-01-01",
    queueEintraege: async () => [],
    liegtVor: async () => false,
    pull: async () => ({ head: { ref: pull.head.ref }, labels: [] }),
    offenePRs: async () => [],
    dateienVon: async () => [],
    notAus: async () => [],
  };
  const lesen = (stand, pfad) => staende[stand][pfad];
  return laufBefunde({ pull, reviews: [], dateien: [{ status: "M", pfad: AKTION_PFAD }], imQueue: true, basis: "basis", kopf: "kopf", lesen, jetzt: JETZT, quellen });
}

test("Kriterium 6: node-version steht in der Hilfe nur am Eingang und im Schritt setup-node, und der Umbau mit Zwischenspeicher meldet keinen Node-Laufzeitwechsel", async () => {
  schluesselVon(WURZEL_ZIEL);
  const zeilen = AKTION_TEXT.split("\n").filter((zeile) => zeile.includes("node-version"));
  assert.deepEqual(zeilen.map((zeile) => zeile.trim()), ["node-version:", "node-version: ${{ inputs.node-version }}"], "node-version nur am Eingang und im Schritt setup-node");
  const ohneUmbau = await freigabeLauf(AKTION_AUF_MASTER, AKTION_AUF_MASTER);
  const mitUmbau = await freigabeLauf(AKTION_AUF_MASTER, AKTION_TEXT);
  assert.ok(!mitUmbau.some((befund) => /node-hauptversion|Antonios Ja/i.test(befund)), `Die Hilfe mit Zwischenspeicher wechselt die Node-Laufzeit nicht; bekommen: ${mitUmbau.join(" | ")}`);
  assert.deepEqual(mitUmbau, ohneUmbau, "Der Umbau der Hilfe ändert die Befunde der Freigabe nicht, auch nicht über eine unbekannte Laufzeit");
});
