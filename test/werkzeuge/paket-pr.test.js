import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes, verify } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const WERKZEUG = fileURLToPath(new URL("../../tools/mutation-laeufe.mjs", import.meta.url));
const REPO = "sundartha/hermes";
const ZWEIG = "paket/4297-probe";
const APP_ID = "424242";
const INSTALLATION = 777;
const COMMIT_NACHRICHT = "Paket: Probe\n\nWarum: Teil von #4297.\n\nZweiter Absatz.\n";
const SCHLUESSEL = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SCHLUESSEL_PEM = SCHLUESSEL.privateKey.export({ type: "pkcs8", format: "pem" });

function leseKoerper(anfrage) {
  return new Promise((fertig) => {
    let text = "";
    anfrage.on("data", (teil) => (text += teil));
    anfrage.on("end", () => fertig(text === "" ? null : JSON.parse(text)));
  });
}

async function doppel(t, { offenerPr = false, pullsStatus = 201, widerrufStatus = 204, haengtBeiInstallation = false, nachricht = COMMIT_NACHRICHT } = {}) {
  const installationsToken = `ghs_${randomBytes(12).toString("hex")}`;
  const aufrufe = [];
  const server = createServer(async (anfrage, antwort) => {
    const koerper = await leseKoerper(anfrage);
    const url = new URL(anfrage.url, "http://doppel");
    aufrufe.push({ methode: anfrage.method, pfad: url.pathname, abfrage: url.searchParams, auth: anfrage.headers.authorization, koerper });
    const sende = (status, inhalt) => {
      antwort.writeHead(status, { "content-type": "application/json" });
      antwort.end(inhalt === undefined ? "" : JSON.stringify(inhalt));
    };
    const schluessel = `${anfrage.method} ${url.pathname}`;
    if (schluessel === `GET /repos/${REPO}/installation`) return haengtBeiInstallation ? undefined : sende(200, { id: INSTALLATION });
    if (schluessel === `POST /app/installations/${INSTALLATION}/access_tokens`) return sende(201, { token: installationsToken });
    if (schluessel === `GET /repos/${REPO}/pulls`) return sende(200, offenerPr ? [{ number: 99 }] : []);
    if (schluessel === `GET /repos/${REPO}/commits/${ZWEIG}`) return sende(200, { commit: { message: nachricht } });
    if (schluessel === `POST /repos/${REPO}/pulls`) return sende(pullsStatus, pullsStatus === 201 ? { number: 100 } : { message: "Validation Failed" });
    if (schluessel === "DELETE /installation/token") return sende(widerrufStatus);
    return sende(404, {});
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  t.after(() => server.close());
  return { aufrufe, installationsToken, api: `http://127.0.0.1:${server.address().port}` };
}

function lauf({ api, appId = APP_ID, schluessel = SCHLUESSEL_PEM, zweig = ZWEIG, frist }) {
  const argumente = [WERKZEUG, "paket-pr", "--api", api, "--app-id", appId, "--repo", REPO, "--branch", zweig];
  if (frist !== undefined) argumente.push("--frist-ms", String(frist));
  const kind = spawn(process.execPath, argumente, { stdio: ["pipe", "pipe", "pipe"] });
  let ausgabe = "";
  kind.stdout.on("data", (teil) => (ausgabe += teil));
  kind.stderr.on("data", (teil) => (ausgabe += teil));
  kind.stdin.end(schluessel);
  return new Promise((fertig) => kind.on("exit", (code) => fertig({ code, ausgabe })));
}

const schreibend = (aufrufe) => aufrufe.filter((aufruf) => aufruf.methode === "POST" && aufruf.pfad === `/repos/${REPO}/pulls`);

test("Ohne offenen PR entsteht genau ein PR mit Titel und Text aus dem obersten Commit, angemeldet mit dem Installations-Token", async (t) => {
  const d = await doppel(t);
  const ergebnis = await lauf(d);
  assert.equal(ergebnis.code, 0, ergebnis.ausgabe);
  const angelegt = schreibend(d.aufrufe);
  assert.equal(angelegt.length, 1);
  assert.deepEqual(angelegt[0].koerper, { title: "Paket: Probe", body: "Warum: Teil von #4297.\n\nZweiter Absatz.", head: ZWEIG, base: "master" });
  assert.equal(angelegt[0].auth, `Bearer ${d.installationsToken}`);
});

test("Das App-JWT ist RS256-signiert, nennt die App-ID und gilt höchstens zehn Minuten", async (t) => {
  const d = await doppel(t);
  await lauf(d);
  const [anmeldung] = d.aufrufe;
  const [kopf, nutzlast, signatur] = anmeldung.auth.replace("Bearer ", "").split(".");
  assert.deepEqual(JSON.parse(Buffer.from(kopf, "base64url")), { alg: "RS256", typ: "JWT" });
  const inhalt = JSON.parse(Buffer.from(nutzlast, "base64url"));
  assert.equal(inhalt.iss, APP_ID);
  assert.ok(Number.isInteger(inhalt.iat) && inhalt.iat > 1_700_000_000 && inhalt.iat < 10_000_000_000, `iat ${inhalt.iat}`);
  assert.equal(inhalt.exp - inhalt.iat, 600);
  const gueltig = verify("RSA-SHA256", Buffer.from(`${kopf}.${nutzlast}`), SCHLUESSEL.publicKey, Buffer.from(signatur, "base64url"));
  assert.equal(gueltig, true);
  assert.equal(d.aufrufe[1].auth, anmeldung.auth);
});

test("Das Installations-Token gilt nur für dieses Repo mit contents lesen und pull_requests schreiben und wird am Ende widerrufen", async (t) => {
  const d = await doppel(t);
  await lauf(d);
  const holen = d.aufrufe.find((aufruf) => aufruf.pfad === `/app/installations/${INSTALLATION}/access_tokens`);
  assert.deepEqual(holen.koerper, { repositories: ["hermes"], permissions: { contents: "read", pull_requests: "write" } });
  const letzter = d.aufrufe.at(-1);
  assert.deepEqual([letzter.methode, letzter.pfad, letzter.auth], ["DELETE", "/installation/token", `Bearer ${d.installationsToken}`]);
});

test("Mit offenem PR für den Zweig gibt es keinen schreibenden Aufruf außer dem Widerruf", async (t) => {
  const d = await doppel(t, { offenerPr: true });
  const ergebnis = await lauf(d);
  assert.equal(ergebnis.code, 0, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /#99/);
  assert.equal(schreibend(d.aufrufe).length, 0);
  assert.deepEqual(d.aufrufe.filter((aufruf) => aufruf.pfad.includes("/commits/")), []);
  const suche = d.aufrufe.find((aufruf) => aufruf.pfad === `/repos/${REPO}/pulls`);
  assert.equal(suche.abfrage.get("head"), `sundartha:${ZWEIG}`);
  assert.equal(suche.abfrage.get("state"), "open");
  assert.equal(d.aufrufe.at(-1).methode, "DELETE");
});

test("Ein Commit ohne Rumpf ergibt einen PR mit leerem Text", async (t) => {
  const d = await doppel(t, { nachricht: "Paket: nur Betreff\n" });
  await lauf(d);
  assert.deepEqual(schreibend(d.aufrufe)[0].koerper, { title: "Paket: nur Betreff", body: "", head: ZWEIG, base: "master" });
});

test("Fehlt App-ID oder Schlüssel, endet der Lauf rot ohne Aufruf und nennt den Namen", async (t) => {
  const d = await doppel(t);
  const ohneId = await lauf({ ...d, appId: "" });
  assert.equal(ohneId.code, 1);
  assert.match(ohneId.ausgabe, /SUNDARTHA_AGENT_APP_ID/);
  const ohneSchluessel = await lauf({ ...d, schluessel: "" });
  assert.equal(ohneSchluessel.code, 1);
  assert.match(ohneSchluessel.ausgabe, /SUNDARTHA_AGENT_PRIVATE_KEY/);
  assert.deepEqual(d.aufrufe, []);
});

test("Ein Zweig außerhalb von paket/ wird abgelehnt, ohne Aufruf", async (t) => {
  const d = await doppel(t);
  for (const zweig of ["master", "system/4297-x", "paket/", "paket/a b", "paket/$(id)"]) {
    const ergebnis = await lauf({ ...d, zweig });
    assert.equal(ergebnis.code, 1, zweig);
  }
  assert.deepEqual(d.aufrufe, []);
});

test("Lehnt GitHub die Anlage ab, ist der Lauf rot, das Token wird widerrufen und weder Token noch Schlüssel stehen in der Ausgabe", async (t) => {
  const d = await doppel(t, { pullsStatus: 422 });
  const ergebnis = await lauf(d);
  assert.equal(ergebnis.code, 1);
  assert.match(ergebnis.ausgabe, /HTTP 422/);
  assert.equal(d.aufrufe.at(-1).methode, "DELETE");
  assert.ok(!ergebnis.ausgabe.includes(d.installationsToken));
  assert.ok(!ergebnis.ausgabe.includes("PRIVATE KEY"));
  assert.ok(!ergebnis.ausgabe.includes(SCHLUESSEL_PEM.split("\n")[1]));
});

test("Scheitert nur der Widerruf, bleibt der PR bestehen und der Lauf grün, die Meldung steht auf stderr", async (t) => {
  const d = await doppel(t, { widerrufStatus: 500 });
  const ergebnis = await lauf(d);
  assert.equal(ergebnis.code, 0, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /Token konnte nicht widerrufen werden/);
  assert.equal(schreibend(d.aufrufe).length, 1);
});

test("Hängt GitHub, bricht der Aufruf nach der Frist ab und der Lauf ist rot", async (t) => {
  const d = await doppel(t, { haengtBeiInstallation: true });
  const ergebnis = await lauf({ ...d, frist: 300 });
  assert.equal(ergebnis.code, 1);
  assert.equal(schreibend(d.aufrufe).length, 0);
});
