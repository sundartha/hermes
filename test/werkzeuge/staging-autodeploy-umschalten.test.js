import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { after, test } from "node:test";

import {
  ANTHROPIC_SCHLUESSEL_BEISPIEL,
  KEINE_SPRACHE_SITZUNGS_GEHEIMNIS,
  KENNZAHLEN_PASSWORT,
  NACHKONTROLLE_LAUF_TOKEN,
  SMOKE_SITZUNGS_GEHEIMNIS,
  STRIPE_SIGNATUR_GEHEIMNIS,
  STRIPE_START_TEST_SCHLUESSEL,
  TELNYX_RESERVIERUNG_SCHLUESSEL,
  VERGLEICH_ELEVENLABS_SCHLUESSEL,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";


const SCHLUESSEL = "rnd_" + "k".repeat(30);
const COMMIT = "d".repeat(40);
const STAGING = { id: "srv-staging1", name: "hermes-staging" };
const WEB = { id: "srv-webstaging2", name: "hermes-web-staging" };
const LIVE = { id: "srv-live3", name: "vodafone-agent" };
const AEHNLICH = { id: "srv-aehnlich4", name: "hermes-staging-alt" };
const STAGING_PFLICHTWERTE = new Map([
  ["ANTHROPIC_API_KEY", ANTHROPIC_SCHLUESSEL_BEISPIEL],
  ["DATABASE_URL", KENNZAHLEN_PASSWORT],
  ["STRIPE_SECRET_KEY", STRIPE_START_TEST_SCHLUESSEL],
  ["STRIPE_WEBHOOK_SECRET", STRIPE_SIGNATUR_GEHEIMNIS],
  ["TELNYX_API_KEY", TELNYX_RESERVIERUNG_SCHLUESSEL],
  ["TELNYX_PUBLIC_KEY", NACHKONTROLLE_LAUF_TOKEN],
  ["TELNYX_CONNECTION_ID", KEINE_SPRACHE_SITZUNGS_GEHEIMNIS],
  ["ELEVENLABS_API_KEY", VERGLEICH_ELEVENLABS_SCHLUESSEL],
  ["ELEVENLABS_AGENT_ID", SMOKE_SITZUNGS_GEHEIMNIS],
  ["SESSION_SECRET", WEB_SITZUNGS_GEHEIMNIS],
  ["MINUTEN_STARTER", "30"],
  ["MINUTEN_PRO", "120"],
]);
const FUELLWERTE_VOR_DEN_PFLICHTWERTEN = 230;
const RENDER_SEITE_STANDARD = 20;
const RENDER_SEITE_HOECHSTENS = 100;
const KUERZESTER_VERRATENER_TEIL = 8;
const server = [];


after(() => {
  for (const eintrag of server) eintrag.close();
});

function dienste(trigger = "commit") {
  return [LIVE, AEHNLICH, STAGING, WEB].map((dienst) => ({ ...dienst, autoDeployTrigger: trigger }));
}

function stagingEinstellungen(abweichend = {}) {
  const fuellwerte = Array.from({ length: FUELLWERTE_VOR_DEN_PFLICHTWERTEN }, (_leer, nummer) => ({
    key: `FUELLWERT_${nummer}`,
    value: "fuellwert",
  }));
  const pflicht = [...STAGING_PFLICHTWERTE]
    .filter(([name]) => abweichend[name] !== null)
    .map(([name, wert]) => ({ key: name, value: abweichend[name] ?? wert }));
  return [...fuellwerte, ...pflicht];
}

function einstellungsSeite(dienstId, einstellungen, url) {
  const eintraege = dienstId === STAGING.id ? einstellungen : [];
  const gewuenscht = Number(url.searchParams.get("limit")) || RENDER_SEITE_STANDARD;
  const groesse = Math.min(gewuenscht, RENDER_SEITE_HOECHSTENS);
  const cursor = url.searchParams.get("cursor");
  const ab = cursor === null ? 0 : Number(cursor.replace("cur", "")) + 1;
  return eintraege.slice(ab, ab + groesse).map((envVar, stelle) => ({ envVar, cursor: `cur${ab + stelle}` }));
}

function teileAbAchtZeichen(wert) {
  const teile = [];
  for (let start = 0; start + KUERZESTER_VERRATENER_TEIL <= wert.length; start += 1) {
    teile.push(wert.slice(start, start + KUERZESTER_VERRATENER_TEIL));
  }
  return teile;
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
  einstellungen = stagingEinstellungen(),
  einstellungsStatus = 200,
} = {}) {
  const aufrufe = [];
  const antwort = createServer(async (anfrage, rueckgabe) => {
    const koerper = await lesen(anfrage);
    const url = new URL(anfrage.url, "http://x");
    const antworten = (code, daten) => {
      rueckgabe.writeHead(code, { "content-type": "application/json" });
      rueckgabe.end(JSON.stringify(daten));
    };
    if (anfrage.headers.authorization !== "Bearer " + SCHLUESSEL) return antworten(401, {});
    const einstellungsPfad = url.pathname.match(/^\/services\/(srv-[a-z0-9]+)\/env-vars$/);
    if (einstellungsPfad !== null) return antworten(einstellungsStatus, einstellungsSeite(einstellungsPfad[1], einstellungen, url));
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
  return { adresse: `http://127.0.0.1:${antwort.address().port}`, aufrufe };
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

test("autodeploy aus ein zweites Mal aendert nichts mehr", async () => {
  const { adresse, aufrufe } = await render();
  await befehl(adresse, ["staging-autodeploy", "--auto", "aus"]);
  aufrufe.length = 0;
  const { exit } = await befehl(adresse, ["staging-autodeploy", "--auto", "aus"]);
  assert.equal(exit, 0);
  assert.deepEqual(aufrufe, []);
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

test("autodeploy meldet rot, wenn Render die Aenderung ablehnt", async () => {
  const { adresse } = await render({ patchStatus: 422 });
  const { exit, zeilen } = await befehl(adresse, ["staging-autodeploy", "--auto", "aus"]);
  assert.equal(exit, 1);
  assert.ok(zeilen.includes("Abbruch im Schritt staging_autodeploy: HTTP 422"));
});

test("autodeploy ohne passenden Dienst aendert keinen der beiden", async () => {
  const { adresse, aufrufe } = await render({ liste: dienste().filter((dienst) => dienst.id !== WEB.id) });
  const { exit, zeilen } = await befehl(adresse, ["staging-autodeploy", "--auto", "aus"]);
  assert.equal(exit, 1);
  assert.deepEqual(aufrufe, []);
  assert.ok(zeilen.includes("Abbruch im Schritt staging_dienst"));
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

test("staging-bauen ohne einen der beiden Dienste baut keinen", async () => {
  const { adresse, aufrufe } = await render({ liste: dienste().filter((dienst) => dienst.id !== WEB.id) });
  const { exit } = await befehl(adresse, ["staging-bauen", "--commit", COMMIT]);
  assert.equal(exit, 1);
  assert.deepEqual(aufrufe, []);
});

test("staging-bauen ist rot, wenn Render den Bau ablehnt, und baut den zweiten Dienst nicht weiter", async () => {
  const { adresse, aufrufe } = await render({ deployStatus: 500 });
  const { exit, zeilen } = await befehl(adresse, ["staging-bauen", "--commit", COMMIT]);
  assert.equal(exit, 1);
  assert.equal(aufrufe.length, 1);
  assert.ok(zeilen.includes("Abbruch im Schritt staging_bauen: HTTP 500"));
});

test("staging-bauen mit falschem Schluessel ist rot und baut nichts", async () => {
  const { adresse, aufrufe } = await render();
  const { exit, zeilen } = await befehl(adresse, ["staging-bauen", "--commit", COMMIT], "falsch");
  assert.equal(exit, 1);
  assert.deepEqual(aufrufe, []);
  assert.ok(zeilen.every((zeile) => !zeile.includes(SCHLUESSEL)));
});

test("staging-bauen verlangt einen 40-stelligen Commit", async () => {
  const { adresse, aufrufe } = await render();
  const { exit } = await befehl(adresse, ["staging-bauen", "--commit", "abc"]);
  assert.equal(exit, 1);
  assert.deepEqual(aufrufe, []);
});

test("autodeploy aendert nichts, wenn Render den Stand des Dienstes nicht liefert", async () => {
  const { adresse, aufrufe } = await render({ leseStatus: 500 });
  const { exit, zeilen } = await befehl(adresse, ["staging-autodeploy", "--auto", "aus"]);
  assert.equal(exit, 1);
  assert.deepEqual(aufrufe, []);
  assert.ok(zeilen.includes("Abbruch im Schritt staging_autodeploy: HTTP 500"));
});

test("zwei Dienste gleichen Namens sind mehrdeutig und werden nicht gebaut", async () => {
  const doppelt = [...dienste(), { ...STAGING, id: "srv-zweites9", autoDeployTrigger: "commit" }];
  const { adresse, aufrufe } = await render({ liste: doppelt });
  const { exit } = await befehl(adresse, ["staging-bauen", "--commit", COMMIT]);
  assert.equal(exit, 1);
  assert.deepEqual(aufrufe, []);
});

test("eine Dienstkennung in fremder Form wird nicht benutzt", async () => {
  const liste = dienste().map((dienst) => (dienst.id === STAGING.id ? { ...dienst, id: "SRV-Gross" } : dienst));
  const { adresse, aufrufe } = await render({ liste });
  const { exit } = await befehl(adresse, ["staging-bauen", "--commit", COMMIT]);
  assert.equal(exit, 1);
  assert.deepEqual(aufrufe, []);
});

test("staging-bauen nimmt nur 201 und 202 als ausgeloest", async () => {
  const { adresse } = await render({ deployStatus: 200 });
  const { exit } = await befehl(adresse, ["staging-bauen", "--commit", COMMIT]);
  assert.equal(exit, 1);
});

for (const name of STAGING_PFLICHTWERTE.keys()) {
  test(`staging-bauen baut keinen Staging-Dienst, wenn auf hermes-staging ${name} leer ist`, async () => {
    const { adresse, aufrufe } = await render({
      einstellungen: stagingEinstellungen({ [name]: "" }),
    });
    const { exit, zeilen } = await befehl(adresse, ["staging-bauen", "--commit", COMMIT]);
    assert.notEqual(exit, 0, `staging-bauen ist rot, wenn ${name} auf hermes-staging leer ist`);
    assert.deepEqual(aufrufe, [], `ohne ${name} wird kein Staging-Dienst gebaut`);
    assert.ok(
      zeilen.some((zeile) => zeile.includes(name)),
      `die Ausgabe nennt den fehlenden Namen ${name}`,
    );
  });
}

test("staging-bauen nennt jeden Namen, der auf hermes-staging ganz fehlt, und baut nichts", async () => {
  const einstellungen = stagingEinstellungen({ TELNYX_CONNECTION_ID: null, SESSION_SECRET: null });
  const { adresse, aufrufe } = await render({ einstellungen });
  const { exit, zeilen } = await befehl(adresse, ["staging-bauen", "--commit", COMMIT]);
  assert.notEqual(exit, 0, "staging-bauen ist rot, wenn Pflichtwerte auf hermes-staging fehlen");
  assert.deepEqual(aufrufe, [], "ohne alle Pflichtwerte wird kein Staging-Dienst gebaut");
  assert.ok(
    zeilen.some((zeile) => zeile.includes("TELNYX_CONNECTION_ID")),
    "die Ausgabe nennt TELNYX_CONNECTION_ID",
  );
  assert.ok(
    zeilen.some((zeile) => zeile.includes("SESSION_SECRET")),
    "die Ausgabe nennt SESSION_SECRET",
  );
});

test("der Abbruch wegen eines fehlenden Pflichtwerts nennt nur Namen, keinen Wert und keinen Teil davon", async () => {
  const { adresse, aufrufe } = await render({
    einstellungen: stagingEinstellungen({ ELEVENLABS_API_KEY: "" }),
  });
  const { exit, zeilen } = await befehl(adresse, ["staging-bauen", "--commit", COMMIT]);
  const text = zeilen.join("\n");
  assert.notEqual(
    exit,
    0,
    "staging-bauen ist rot, wenn ELEVENLABS_API_KEY auf hermes-staging leer ist",
  );
  assert.deepEqual(aufrufe, []);
  assert.ok(text.includes("ELEVENLABS_API_KEY"), "die Ausgabe nennt ELEVENLABS_API_KEY");
  for (const [name, wert] of STAGING_PFLICHTWERTE) {
    for (const teil of teileAbAchtZeichen(wert)) {
      assert.ok(!text.includes(teil), `die Ausgabe enthält keinen Teil des Werts von ${name}`);
    }
  }
});

for (const code of [403, 500]) {
  test(`staging-bauen baut nichts, wenn Render die Einstellungen von hermes-staging nicht liefert (HTTP ${code})`, async () => {
    const { adresse, aufrufe } = await render({ einstellungsStatus: code });
    const { exit } = await befehl(adresse, ["staging-bauen", "--commit", COMMIT]);
    assert.notEqual(
      exit,
      0,
      `staging-bauen ist rot, wenn Render die Einstellungen mit HTTP ${code} verweigert`,
    );
    assert.deepEqual(aufrufe, [], "ohne gelesene Einstellungen wird kein Staging-Dienst gebaut");
  });
}

test("staging-bauen liest die Einstellungen von hermes-staging über alle Seiten und nennt nur den leeren Namen", async () => {
  const { adresse, aufrufe } = await render({
    einstellungen: stagingEinstellungen({ TELNYX_PUBLIC_KEY: "" }),
  });
  const { exit, zeilen } = await befehl(adresse, ["staging-bauen", "--commit", COMMIT]);
  assert.notEqual(
    exit,
    0,
    "staging-bauen ist rot, wenn TELNYX_PUBLIC_KEY auf der letzten Seite leer ist",
  );
  assert.deepEqual(aufrufe, []);
  assert.ok(
    zeilen.some((zeile) => zeile.includes("TELNYX_PUBLIC_KEY")),
    "die Ausgabe nennt TELNYX_PUBLIC_KEY",
  );
  for (const name of [...STAGING_PFLICHTWERTE.keys()].filter(
    (eintrag) => eintrag !== "TELNYX_PUBLIC_KEY",
  )) {
    assert.ok(
      !zeilen.some((zeile) => zeile.includes(name)),
      `${name} ist auf einer späteren Seite gesetzt und wird nicht genannt`,
    );
  }
});
