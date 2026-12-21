import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { baueErgebnis, fehlerZeile, waehleSzenarien } from "../../scripts/last/ergebnis.js";
import { bewerteLauf } from "../../scripts/last/schwellen.mjs";
import { fuehreStagingLastlaufAus } from "../../scripts/last/staging.mjs";
import { baueWebhooks, signerAusPem } from "../../scripts/last/webhooks.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";

const STAGING = readFileSync(new URL("../../.github/workflows/staging.yml", import.meta.url), "utf8");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_UNAUTHORIZED = 401;
const HTTP_SERVERFEHLER = 500;
const JETZT_MS = 1_800_000_000_000;
const STATUS_TOKEN = "status-token-nur-im-test-0123456789abcdef";
const ERSATZ = "https://ersatz-last.example.invalid";
const ECHTES_WORKOS = "https://api.workos.com";
const SCHLUESSEL = crypto.generateKeyPairSync("ed25519");
const PEM = SCHLUESSEL.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const UMGEBUNG = Object.freeze({
  STAGING_STATUS_TOKEN: STATUS_TOKEN,
  STAGING_ERSATZ_ZUGANG: ERSATZ_ZUGANG_TESTWERT,
  STAGING_ERSATZ_ADRESSE: ERSATZ,
  GITHUB_SHA: COMMIT,
});
const GRUEN = {
  fehlerquoteProzent: 0.1,
  verloreneAnrufe: 0,
  wartezeitSekunden: 3,
  routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 200 }],
};
const CI_ROUTEN = Object.freeze([
  ["route_mcp_anmeldung", 500],
  ["route_place_call", 1000],
  ["route_anruf_status", 500],
  ["route_anruf_ergebnis", 500],
  ["route_webhook_telnyx", 300],
  ["route_webhook_elevenlabs", 300],
  ["route_app_login", 1000],
]);

function job(name) {
  const treffer = STAGING.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z]+:\\n|(?![\\s\\S]))`, "m"));
  assert.ok(treffer, `Job ${name} fehlt in staging.yml`);
  return treffer[1];
}

const ersatzStatus = () => new Response(JSON.stringify({ cpu: 12, offeneAnfragen: 1, fehlerquote: 0, gespraechMs: 1000, unbekanntePfade: [] }), { status: HTTP_OK });
const loginZumErsatz = () =>
  new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?client_id=c&state=s&redirect_uri=${encodeURIComponent(`${STAGING_ADRESSE}/auth/callback`)}` } });

function aufbau({ commit = COMMIT, anrufe = "attrappe", statusHttp = HTTP_OK, ergebnis = GRUEN, ersatzAntwort = ersatzStatus, loginAntwort = loginZumErsatz } = {}) {
  const stand = { urls: [], kopfe: [], k6: [] };
  const staging = {
    "/healthz": () => new Response(JSON.stringify({ ok: true, commit }), { status: HTTP_OK }),
    "/intern/status": (anfrage) => {
      const kopf = anrufe === null || anfrage.headers.authorization !== `Bearer ${STATUS_TOKEN}` ? {} : { "x-hermes-anrufe": anrufe };
      return new Response("{}", { status: statusHttp, headers: kopf });
    },
    "/auth/login": () => loginAntwort(),
  };
  const abfrage = async (url, anfrage) => {
    stand.urls.push(url);
    stand.kopfe.push(anfrage);
    const adresse = new URL(url);
    if (adresse.origin === ERSATZ && adresse.pathname === "/status") return ersatzAntwort();
    return staging[adresse.pathname](anfrage);
  };
  const fuehreAus = async (befehl, konfiguration) => {
    stand.k6.push({ befehl, konfiguration });
    return ergebnis;
  };
  return { stand, optionen: { umgebung: UMGEBUNG, abfrage, fuehreAus, k6Befehl: ["k6"], jetztMs: () => JETZT_MS } };
}

async function laufeOhneAbbruch(optionen) {
  try {
    return await fuehreStagingLastlaufAus(optionen);
  } catch (fehler) {
    return assert.fail(`der Staging-Lauf mit Ersatz-Werten startet k6, brach aber ab: ${fehler.message}`);
  }
}

test("H3 Workflow: der Lastlauf startet nachts und per Eingabe ohne Adresse, die Deploy-Pruefung bleibt bei push und ohne Lastlauf-Eingabe", () => {
  assert.match(STAGING, /^ {2}schedule:\n {4}- cron: "\d+ \d+ \* \* \*"$/m);
  assert.match(STAGING, /^ {6}lastlauf:\n {8}description: .+\n {8}type: boolean\n {8}default: false$/m);
  assert.ok(!/inputs\.(url|adresse|ziel)/i.test(STAGING));
  assert.match(job("lastlauf"), /^ {4}if: github\.event_name == 'workflow_dispatch' && inputs\.lastlauf && !inputs\.alarmprobe$/m);
  assert.match(job("entscheiden"), /^ {4}if: github\.event_name == 'push' \|\| github\.event_name == 'schedule' \|\| \(github\.event_name == 'workflow_dispatch' && \(!inputs\.lastlauf \|\| inputs\.alarmprobe\)\)$/m);
  assert.match(job("staging"), /^ {4}needs: entscheiden\n {4}if: needs\.entscheiden\.outputs\.bauen == 'ja'$/m);
});

test("H3 Workflow: der Lastlauf teilt die Concurrency-Gruppe des Deploy-Prueffjobs, liest Status-Token, Ersatz-Zugang und Ersatz-Adresse und nennt keine Adresse", () => {
  const text = job("lastlauf");
  assert.match(text, /^ {4}concurrency:\n {6}group: staging-push\n {6}cancel-in-progress: false$/m);
  const geheim = [...text.matchAll(/secrets\.(\w+)/g)].map((treffer) => treffer[1]).sort();
  assert.deepEqual(geheim, ["STAGING_ERSATZ_ZUGANG", "STAGING_METRIK_TOKEN", "STAGING_METRIK_URL", "STAGING_STATUS_TOKEN"], "der Lastlauf liest kein Testtoken und keinen Telnyx-Schluessel mehr");
  assert.deepEqual([...text.matchAll(/vars\.(\w+)/g)].map((treffer) => treffer[1]), ["STAGING_ERSATZ_ADRESSE"]);
  assert.match(text, /^ {10}STAGING_ERSATZ_ZUGANG: \$\{\{ secrets\.STAGING_ERSATZ_ZUGANG \}\}$/m);
  assert.match(text, /^ {10}STAGING_ERSATZ_ADRESSE: \$\{\{ vars\.STAGING_ERSATZ_ADRESSE \}\}$/m);
  assert.match(text, /run: node scripts\/last\/staging\.mjs k6$/m);
  assert.ok(!/https?:\/\//.test(text));
  assert.ok(!/SKIP_TWILIO_SIGNATURE_CHECK|OUTBOUND_FROZEN|DEV_LOGIN/.test(text));
  assert.match(STAGING, /^ {2}group: staging-\$\{\{ github\.event_name \}\}$/m);
});

test("H3 Lauf: Staging gleicher Stand, ohne echte Telefonie und am Ersatz angebunden, der Lauf geht gegen die feste Staging-Adresse und wird mit den Schwellen bewertet", async () => {
  const { stand, optionen } = aufbau();
  const ergebnis = await laufeOhneAbbruch(optionen);
  assert.deepEqual(ergebnis, { ergebnis: GRUEN, urteil: { gruen: true, gruende: [] } });
  assert.deepEqual(stand.urls, [`${STAGING_ADRESSE}/healthz`, `${STAGING_ADRESSE}/intern/status`, `${ERSATZ}/status`, `${STAGING_ADRESSE}/auth/login`]);
  const [healthz, status, ersatz, login] = stand.kopfe;
  assert.equal(status.headers.authorization, `Bearer ${STATUS_TOKEN}`);
  assert.deepEqual([healthz.redirect, status.redirect, ersatz.redirect], ["error", "error", "error"]);
  assert.equal(login.redirect, "manual", "nur die Pruefung der Login-Weiterleitung liest location selbst");
  assert.equal(stand.k6.length, 1);
});

test("H3 Lauf: die k6-Konfiguration des Staging-Laufs nennt den Kundenweg mit Ersatz, kein festes Token, keine Webhooks und keine ausgelassenen Routen", async () => {
  const { stand, optionen } = aufbau();
  await laufeOhneAbbruch(optionen);
  const [{ konfiguration }] = stand.k6;
  assert.equal(konfiguration.kundenweg, true);
  assert.equal(konfiguration.art, "kurz");
  assert.deepEqual(konfiguration.ziele, [STAGING_ADRESSE]);
  assert.equal(new URL(konfiguration.ersatz).origin, ERSATZ);
  assert.equal(konfiguration.ersatzZugang, ERSATZ_ZUGANG_TESTWERT);
  assert.equal(konfiguration.aufrufkennung, `${JETZT_MS}-0`, "die Aufrufkennung des Kurzlaufs ist Uhr und Stufe 0");
  assert.deepEqual([konfiguration.tokens, konfiguration.webhooks, konfiguration.ausgelassen], [undefined, undefined, undefined]);
});

test("H3 Lauf: die Schwellen gelten wie im CI, eine Fehlerquote von 0,5 Prozent macht den Staging-Lauf rot", async () => {
  const { optionen } = aufbau({ ergebnis: { ...GRUEN, fehlerquoteProzent: 0.5 } });
  const { urteil } = await laufeOhneAbbruch(optionen);
  assert.deepEqual(urteil, { gruen: false, gruende: ["fehlerquote"] });
});

test("H3 Webhooks: signerAusPem signiert wie Telnyx, Zeitstempel und Rumpf getrennt durch einen senkrechten Strich", () => {
  const [webhook] = baueWebhooks(signerAusPem(PEM), 1, 1700000000);
  assert.equal(webhook.kopf["telnyx-timestamp"], "1700000000");
  assert.ok(
    crypto.verify(null, Buffer.from(`1700000000|${webhook.koerper}`), SCHLUESSEL.publicKey, Buffer.from(webhook.kopf["telnyx-signature-ed25519"], "base64")),
  );
});

const unerreichbar = async () => {
  throw new TypeError("fetch failed");
};
const PRUEFPFADE = ["/healthz", "/intern/status", "/status"];

const ABBRUECHE = [
  ["Staging meldet einen anderen Stand", { commit: "f".repeat(40) }, /stand_unerwartet/, ["/healthz"]],
  ["Staging meldet echte Telefonie", { anrufe: "echt" }, /anrufe_nicht_belegt_ohne_echte_telefonie/, ["/healthz", "/intern/status"]],
  ["Staging meldet gesperrte Anrufe, die sich nicht messen lassen", { anrufe: "gesperrt" }, /anrufe_nicht_belegt_ohne_echte_telefonie/, ["/healthz", "/intern/status"]],
  ["Staging meldet die Anruflage gar nicht", { anrufe: null }, /anrufe_nicht_belegt_ohne_echte_telefonie/, ["/healthz", "/intern/status"]],
  ["der Ersatz antwortet mit 500", { ersatzAntwort: () => new Response("{}", { status: HTTP_SERVERFEHLER }) }, /Staging-Lastlauf abgebrochen: ersatz_nicht_erreichbar/, PRUEFPFADE],
  ["der Ersatz antwortet ohne JSON", { ersatzAntwort: () => new Response("kein json", { status: HTTP_OK }) }, /Staging-Lastlauf abgebrochen: ersatz_nicht_erreichbar/, PRUEFPFADE],
  ["der Ersatz ist nicht erreichbar", { ersatzAntwort: unerreichbar }, /Staging-Lastlauf abgebrochen: ersatz_nicht_erreichbar/, PRUEFPFADE],
  [
    "Staging leitet den Login an echtes WorkOS",
    { loginAntwort: () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ECHTES_WORKOS}/user_management/authorize?client_id=c` } }) },
    /Staging-Lastlauf abgebrochen: ersatz_nicht_angebunden/,
    [...PRUEFPFADE, "/auth/login"],
  ],
  ["Staging leitet den Login gar nicht weiter", { loginAntwort: () => new Response("", { status: HTTP_OK }) }, /Staging-Lastlauf abgebrochen: ersatz_nicht_angebunden/, [...PRUEFPFADE, "/auth/login"]],
];

for (const [name, abweichung, grund, pfade] of ABBRUECHE) {
  test(`SG-30 Staging-Lastlauf bricht vor dem ersten Request des Laufs ab: ${name}`, async () => {
    const { stand, optionen } = aufbau(abweichung);
    await assert.rejects(fuehreStagingLastlaufAus(optionen), grund);
    assert.deepEqual(stand.urls.map((url) => new URL(url).pathname), pfade);
    assert.deepEqual(stand.k6, []);
  });
}

test("H3 Vorabpruefung: leitet Staging den Login an denselben Ursprung des Ersatzes in anderer Schreibweise, gilt das als Ersatz und k6 startet", async () => {
  const andereSchreibweise = "https://Ersatz-Last.Example.invalid:443";
  const loginAntwort = () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${andereSchreibweise}/user_management/authorize?client_id=c` } });
  const { stand, optionen } = aufbau({ loginAntwort });
  const ergebnis = await laufeOhneAbbruch(optionen);
  assert.deepEqual(ergebnis.urteil, { gruen: true, gruende: [] });
  assert.deepEqual(stand.urls.map((url) => new URL(url).pathname), [...PRUEFPFADE, "/auth/login"]);
  assert.equal(stand.k6.length, 1, "Grossbuchstaben im Host und der Standardport 443 machen den Ersatz nicht zu einem fremden Ursprung");
});

test("H3 Abbruch: ein fehlender Wert stoppt den Lauf, bevor Staging angefragt wird", async () => {
  for (const name of Object.keys(UMGEBUNG)) {
    const { stand, optionen } = aufbau();
    const umgebung = { ...UMGEBUNG, [name]: "  " };
    await assert.rejects(fuehreStagingLastlaufAus({ ...optionen, umgebung }), new RegExp(`${name}_fehlt`));
    assert.deepEqual(stand.urls, []);
    assert.deepEqual(stand.k6, []);
  }
});

for (const adresse of ["http://ersatz-last.example.invalid", "https://nutzer:passwort@ersatz-last.example.invalid", "keine adresse"]) {
  test(`SG-30 Abbruch: die Ersatz-Adresse ${adresse} ist unerlaubt, kein Request und kein k6`, async () => {
    const { stand, optionen } = aufbau();
    const umgebung = { ...UMGEBUNG, STAGING_ERSATZ_ADRESSE: adresse };
    await assert.rejects(fuehreStagingLastlaufAus({ ...optionen, umgebung }), /Staging-Lastlauf abgebrochen: ersatz_adresse_unerlaubt/);
    assert.deepEqual(stand.urls, []);
    assert.deepEqual(stand.k6, []);
  });
}

test("H3 Abbruch: ist Staging nicht erreichbar oder lehnt den Statusschluessel ab, laeuft kein k6", async () => {
  const { stand, optionen } = aufbau();
  await assert.rejects(fuehreStagingLastlaufAus({ ...optionen, abfrage: unerreichbar }), /staging_nicht_erreichbar/);
  const abgelehnt = aufbau({ statusHttp: HTTP_UNAUTHORIZED, anrufe: null });
  await assert.rejects(fuehreStagingLastlaufAus(abgelehnt.optionen), /anrufe_nicht_belegt_ohne_echte_telefonie/);
  assert.deepEqual([stand.k6, abgelehnt.stand.k6], [[], []]);
});

test("H3 Ergebnis: ohne Routenliste meldet baueErgebnis die Routen des CI-Laufs mit ihren Budgets, Durchschnitt und p95", () => {
  const metriken = Object.fromEntries(CI_ROUTEN.map(([name], stelle) => [name, { values: { avg: stelle + 1, "p(95)": stelle + 100 } }]));
  const { routen } = baueErgebnis({ metrics: metriken });
  assert.deepEqual(
    routen,
    CI_ROUTEN.map(([name, budgetMs], stelle) => ({ name, budgetMs, mittelMs: stelle + 1, istMs: stelle + 100 })),
  );
});

const ROUTEN_BEWERTUNG = [
  ["Route ohne Budget mit hohem Messwert", [{ name: "route_abo", budgetMs: null, mittelMs: 9000, istMs: 90_000 }], []],
  ["Route ohne Budget ohne Messwert", [{ name: "route_anruf_ereignis", budgetMs: null, mittelMs: undefined, istMs: undefined }], []],
  ["Route mit Budget ohne Messwert", [{ name: "route_app_login", budgetMs: 1000, mittelMs: undefined, istMs: undefined }], ["messwert_fehlt:route_app_login"]],
  ["Route mit Budget darueber", [{ name: "route_kontostand", budgetMs: 1000, mittelMs: 400, istMs: 1001 }], ["route_ueber_budget:route_kontostand"]],
  ["Route mit Budget genau darauf", [{ name: "route_kontostand", budgetMs: 1000, mittelMs: 400, istMs: 1000 }], []],
];

for (const [name, routen, gruende] of ROUTEN_BEWERTUNG) {
  test(`H3 Ergebnis: Routen mit budgetMs null gehen nicht in die Bewertung ein, Routen mit Budget schon: ${name}`, () => {
    const routenBefund = bewerteLauf({ ...GRUEN, routen: [...GRUEN.routen, ...routen] }).gruende;
    assert.deepEqual(routenBefund, gruende);
  });
}

const SCHWAERZUNG = [
  ["Sitzungs-Cookie", "Cookie: __Host-session=abc.def123; Path=/", "Cookie: __Host-session=<geheim>; Path=/"],
  ["OAuth-Code in der Rueckleitung", "callback?code=xyz789&state=s1", "callback?code=<geheim>&state=s1"],
  ["PKCE-Pruefwert", "grant_type=authorization_code&code=xyz&code_verifier=geheimerwert", "grant_type=authorization_code&code=<geheim>&code_verifier=<geheim>"],
  ["login_hint", "authorize?login_hint=kundin@last.invalid&state=s", "authorize?login_hint=<geheim>&state=s"],
  ["Bearer wie bisher", "Authorization: Bearer abc", "Authorization: <geheim>"],
  ["token wie bisher", '{"access_token":"abc"}', "{'access_token':'<geheim>'}"],
];

for (const [name, text, erwartet] of SCHWAERZUNG) {
  test(`H3 Fehlerzeile: ${name} erscheint geschwaerzt`, () => {
    assert.equal(fehlerZeile({ szenario: "kunde", route: "route_app_login", text }), `ablauf_fehler | kunde | route_app_login | ${erwartet}`);
  });
}

test("H3 Ergebnis: Szenarien werden nach Namen gewaehlt, ohne Angabe laufen alle", () => {
  const alle = { a: 1, b: 2, c: 3 };
  assert.equal(waehleSzenarien(alle, undefined), alle);
  assert.deepEqual(waehleSzenarien(alle, ["a", "c"]), { a: 1, c: 3 });
  assert.deepEqual(waehleSzenarien(alle, []), {});
});
