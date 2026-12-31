import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { after, test } from "node:test";

import { stagingAutodeploy, stagingBauenAusloesen } from "../../tools/deploy-weg/staging.mjs";
import { RENDER_SCHLUESSEL_ABGELEHNT } from "../gemeinsam/erfundene-geheimnisse.js";

const SCHLUESSEL = "rnd_" + "k".repeat(30);
const COMMIT = "d".repeat(40);
const STAGING = { id: "srv-staging1", name: "hermes-staging" };
const WEB = { id: "srv-webstaging2", name: "hermes-web-staging" };
const LIVE = { id: "srv-live3", name: "vodafone-agent" };
const AEHNLICH = { id: "srv-aehnlich4", name: "hermes-staging-alt" };
const server = [];

after(() => {
  for (const eintrag of server) eintrag.close();
});

function dienste(trigger = "commit") {
  return [LIVE, AEHNLICH, STAGING, WEB].map((dienst) => ({ ...dienst, autoDeployTrigger: trigger }));
}

async function lesen(anfrage) {
  const stuecke = [];
  for await (const stueck of anfrage) stuecke.push(stueck);
  const text = Buffer.concat(stuecke).toString();
  return text === "" ? null : JSON.parse(text);
}

async function render({
  liste = dienste(),
  deployStatus = 201,
  patchStatus = 200,
  leseStatus = 200,
} = {}) {
  const aufrufe = [];
  const schreibversuche = [];
  const antwort = createServer(async (anfrage, rueckgabe) => {
    const koerper = await lesen(anfrage);
    const url = new URL(anfrage.url, "http://x");
    const antworten = (code, daten) => {
      rueckgabe.writeHead(code, { "content-type": "application/json" });
      rueckgabe.end(JSON.stringify(daten));
    };
    if (anfrage.method !== "GET") schreibversuche.push(`${anfrage.method} ${url.pathname}`);
    if (anfrage.headers.authorization !== "Bearer " + SCHLUESSEL) return antworten(401, {});
    const einzeln = url.pathname.match(/^\/services\/(srv-[a-z0-9]+)(\/deploys)?$/);
    const dienst = liste.find((eintrag) => eintrag.id === einzeln?.[1]);
    if (url.pathname === "/services" && anfrage.method === "GET") {
      const name = url.searchParams.get("name");
      return antworten(200, liste.filter((eintrag) => eintrag.name.includes(name)).map((service) => ({ cursor: "c", service })));
    }
    if (dienst === undefined) return antworten(404, {});
    if (einzeln[2] === "/deploys") {
      aufrufe.push({ methode: anfrage.method, id: dienst.id, koerper });
      return antworten(deployStatus, { id: "dep-abc" });
    }
    if (anfrage.method === "PATCH") {
      aufrufe.push({ methode: "PATCH", id: dienst.id, koerper });
      if (patchStatus === 200) dienst.autoDeployTrigger = koerper.autoDeployTrigger;
      return antworten(patchStatus, dienst);
    }
    return antworten(leseStatus, dienst);
  });
  await new Promise((fertig) => antwort.listen(0, "127.0.0.1", fertig));
  server.push(antwort);
  return { adresse: `http://127.0.0.1:${antwort.address().port}`, aufrufe, schreibversuche };
}

async function befehl(adresse, argumente, schluessel = SCHLUESSEL) {
  const lauf = spawn(process.execPath, ["tools/deploy-weg.mjs", ...argumente], {
    env: { PATH: process.env.PATH, RENDER_API_KEY: schluessel, RENDER_API_URL: adresse },
  });
  const zeilen = [];
  lauf.stdout.on("data", (stueck) => zeilen.push(...stueck.toString().split("\n")));
  lauf.stderr.on("data", (stueck) => zeilen.push(...stueck.toString().split("\n")));
  const exit = await new Promise((fertig) => lauf.on("close", fertig));
  return { exit, zeilen };
}

test("autodeploy aus setzt beide Staging-Dienste auf off und sonst keinen", async () => {
  const { adresse, aufrufe } = await render();
  const { exit, zeilen } = await befehl(adresse, ["staging-autodeploy", "--auto", "aus"]);
  assert.equal(exit, 0);
  assert.deepEqual(aufrufe, [
    { methode: "PATCH", id: STAGING.id, koerper: { autoDeployTrigger: "off" } },
    { methode: "PATCH", id: WEB.id, koerper: { autoDeployTrigger: "off" } },
  ]);
  assert.ok(zeilen.includes("Staging-Dienst hermes-staging: Auto-Deploy off"));
  assert.ok(zeilen.includes("Staging-Dienst hermes-web-staging: Auto-Deploy off"));
});

test("autodeploy an nimmt zurueck auf commit", async () => {
  const { adresse, aufrufe } = await render({ liste: dienste("off") });
  const { exit, zeilen } = await befehl(adresse, ["staging-autodeploy", "--auto", "an"]);
  assert.equal(exit, 0);
  assert.deepEqual(
    aufrufe.map((eintrag) => eintrag.koerper),
    [{ autoDeployTrigger: "commit" }, { autoDeployTrigger: "commit" }],
  );
  assert.ok(zeilen.includes("Staging-Dienst hermes-staging: Auto-Deploy commit"));
});

test("autodeploy lehnt andere Werte als aus und an ab", async () => {
  const { adresse, aufrufe } = await render();
  const { exit } = await befehl(adresse, ["staging-autodeploy", "--auto", "off"]);
  assert.equal(exit, 1);
  assert.deepEqual(aufrufe, []);
});

for (const code of [201, 202]) {
  test(`staging-bauen loest beide Staging-Dienste fuer genau den Commit aus (HTTP ${code})`, async () => {
    const { adresse, aufrufe } = await render({ deployStatus: code });
    const { exit, zeilen } = await befehl(adresse, ["staging-bauen", "--commit", COMMIT]);
    assert.equal(exit, 0);
    assert.deepEqual(aufrufe, [
      { methode: "POST", id: STAGING.id, koerper: { commitId: COMMIT } },
      { methode: "POST", id: WEB.id, koerper: { commitId: COMMIT } },
    ]);
    assert.ok(zeilen.includes(`Staging-Dienst hermes-staging: Bau für ${COMMIT} ausgelöst (HTTP ${code})`));
    assert.ok(zeilen.includes(`Staging-Dienst hermes-web-staging: Bau für ${COMMIT} ausgelöst (HTTP ${code})`));
  });
}

test("staging-bauen ist rot, wenn Render den Bau ablehnt, und baut den zweiten Dienst nicht weiter", async () => {
  const { adresse, aufrufe } = await render({ deployStatus: 500 });
  const { exit, zeilen } = await befehl(adresse, ["staging-bauen", "--commit", COMMIT]);
  assert.equal(exit, 1);
  assert.equal(aufrufe.length, 1);
  assert.ok(zeilen.includes("Abbruch im Schritt staging_bauen: HTTP 500"));
});

test("staging-bauen mit einem Schluessel, den Render ablehnt, ist rot, versucht keinen Bau und gibt den Schluessel nur als Maskierung fuer GitHub aus", async () => {
  const { adresse, schreibversuche } = await render();
  const { exit, zeilen } = await befehl(adresse, ["staging-bauen", "--commit", COMMIT], RENDER_SCHLUESSEL_ABGELEHNT);
  assert.equal(exit, 1);
  assert.deepEqual(schreibversuche, []);
  assert.deepEqual(zeilen.filter((zeile) => zeile.includes(RENDER_SCHLUESSEL_ABGELEHNT)), [`::add-mask::${RENDER_SCHLUESSEL_ABGELEHNT}`]);
});

test("staging-bauen verlangt einen 40-stelligen Commit", async () => {
  const { adresse, aufrufe } = await render();
  const { exit } = await befehl(adresse, ["staging-bauen", "--commit", "abc"]);
  assert.equal(exit, 1);
  assert.deepEqual(aufrufe, []);
});

const STUMM = { melde: () => undefined };
const zugang = (adresse) => ({ renderUrl: adresse, renderSchluessel: SCHLUESSEL });
const aus = (adresse) => stagingAutodeploy({ einstellungen: zugang(adresse), zustand: "off", ausgabe: STUMM });
const bauen = (adresse) => stagingBauenAusloesen({ einstellungen: zugang(adresse), commit: COMMIT, ausgabe: STUMM });

test("autodeploy aus aendert nichts mehr, wenn beide Staging-Dienste schon auf off stehen", async () => {
  const { adresse, aufrufe } = await render({ liste: dienste("off") });
  assert.equal(await aus(adresse), true);
  assert.deepEqual(aufrufe, []);
});

const OHNE_WEB = dienste().filter((dienst) => dienst.id !== WEB.id);
const STAGING_DOPPELT = [...dienste(), { ...STAGING, id: "srv-zweites9", autoDeployTrigger: "commit" }];
const FREMDE_KENNUNG = dienste().map((dienst) => (dienst.id === STAGING.id ? { ...dienst, id: "SRV-Gross" } : dienst));
const ABBRUECHE = [
  { fall: "autodeploy ohne einen der beiden Dienste", ausloesen: aus, lage: { liste: OHNE_WEB }, abbruch: { schritt: "staging_dienst", http: null }, geschrieben: [] },
  { fall: "autodeploy, wenn Render den Stand des Dienstes nicht liefert,", ausloesen: aus, lage: { leseStatus: 500 }, abbruch: { schritt: "staging_autodeploy", http: 500 }, geschrieben: [] },
  { fall: "autodeploy, wenn Render die Aenderung ablehnt,", ausloesen: aus, lage: { patchStatus: 422 }, abbruch: { schritt: "staging_autodeploy", http: 422 }, geschrieben: [STAGING.id] },
  { fall: "staging-bauen ohne einen der beiden Dienste", ausloesen: bauen, lage: { liste: OHNE_WEB }, abbruch: { schritt: "staging_dienst", http: null }, geschrieben: [] },
  { fall: "staging-bauen bei zwei Diensten gleichen Namens", ausloesen: bauen, lage: { liste: STAGING_DOPPELT }, abbruch: { schritt: "staging_dienst", http: null }, geschrieben: [] },
  { fall: "staging-bauen bei einer Dienstkennung in fremder Form", ausloesen: bauen, lage: { liste: FREMDE_KENNUNG }, abbruch: { schritt: "staging_dienst", http: null }, geschrieben: [] },
  { fall: "staging-bauen bei der Antwort 200 statt 201 oder 202", ausloesen: bauen, lage: { deployStatus: 200 }, abbruch: { schritt: "staging_bauen", http: 200 }, geschrieben: [STAGING.id] },
];

for (const { fall, ausloesen, lage, abbruch, geschrieben } of ABBRUECHE) {
  test(`${fall} bricht ab im Schritt ${abbruch.schritt} und schreibt ${geschrieben.length === 0 ? "keinen Dienst" : "nur den ersten Dienst"}`, async () => {
    const { adresse, aufrufe } = await render(lage);
    await assert.rejects(ausloesen(adresse), abbruch);
    assert.deepEqual(aufrufe.map(({ id }) => id), geschrieben);
  });
}
