import assert from "node:assert/strict";
import { test } from "node:test";

import { fehlerZeile } from "../../scripts/last/ergebnis.js";
import { bewerteLauf } from "../../scripts/last/schwellen.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { artJobs, ladeLasttest, lastlaufSchritt } from "../helpers/lasttest-reihe.js";
import { textMitAusdruecken, workflow } from "../helpers/workflow-ausdruck.js";
import { gestellterBestand } from "./bestand-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";
import { fuehreMitRenderAus } from "./staging-lauf.js";
import { statusAntwort } from "./staging-soll.js";
import { COMMIT, ERSATZ, messwertAntwort, METRIK_ADRESSE, UMGEBUNG } from "./staging-zugaenge.js";

const STAGING = workflow("staging.yml");
const LASTTEST = ladeLasttest();
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_SERVERFEHLER = 500;
const JETZT_MS = 1_800_000_000_000;
const ECHTES_WORKOS = "https://api.workos.com";
const { STAGING_STATUS_TOKEN: STATUS_TOKEN } = UMGEBUNG;
const VOM_LETZTEN_LAUF = Object.freeze({ fehlerquote: 2, rueckfrageAnteil: 0, gespraechMs: 2000, wartezeiten: "aus", stripeGrenzen: "echt" });
const GRUEN = {
  fehlerquoteProzent: 0.1,
  verloreneAnrufe: 0,
  wartezeitSekunden: 3,
  routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 200 }],
};

const VORAB_CPU_PROZENT = 99;
const CPU_ANZAHL = 0.5;
const mitCpuAnzahl = (koerper) => new Response(JSON.stringify({ ...koerper, cpuAnzahl: CPU_ANZAHL }), { status: HTTP_OK });
const loginZumErsatz = () =>
  new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?client_id=c&state=s&redirect_uri=${encodeURIComponent(`${STAGING_ADRESSE}/auth/callback`)}` } });

function aufbau({ anrufe = "attrappe", ergebnis = GRUEN, ersatzStatus = mitCpuAnzahl, loginAntwort = loginZumErsatz } = {}) {
  const stand = { urls: [], anfragen: [], k6: [] };
  const ersatz = baueErsatz({ vorher: VOM_LETZTEN_LAUF, cpu: () => VORAB_CPU_PROZENT, status: ersatzStatus });
  const staging = {
    "/healthz": () => new Response(JSON.stringify({ ok: true, commit: COMMIT }), { status: HTTP_OK }),
    "/intern/status": (anfrage) => {
      const angemeldet = anfrage.headers.authorization === `Bearer ${STATUS_TOKEN}`;
      return statusAntwort({ anrufe: angemeldet ? anrufe : null });
    },
    "/auth/login": () => loginAntwort(),
  };
  const abfrage = async (url, anfrage) => {
    stand.urls.push(url);
    stand.anfragen.push({ url, ...anfrage, waehrendK6: stand.k6.length > 0 });
    const adresse = new URL(url);
    if (adresse.origin === ERSATZ) return ersatz.abfrage(url, anfrage);
    if (adresse.origin === METRIK_ADRESSE) return messwertAntwort();
    return staging[adresse.pathname](anfrage);
  };
  const fuehreAus = async (befehl, konfiguration) => {
    stand.k6.push({ befehl, konfiguration });
    return ergebnis;
  };
  return { stand, ersatz, optionen: { umgebung: UMGEBUNG, abfrage, oeffneDatenbank: gestellterBestand(), fuehreAus, k6Befehl: ["k6"], jetztMs: () => JETZT_MS } };
}

async function laufeOhneAbbruch(optionen) {
  try {
    return await fuehreMitRenderAus(optionen);
  } catch (fehler) {
    return assert.fail(`der Staging-Lauf mit Ersatz-Werten startet k6, brach aber ab: ${fehler.message}`);
  }
}

test("H3 Workflow: die Deploy-Pruefung laeuft einmal jede Nacht", () => {
  const termine = STAGING.on.schedule.map(({ cron }) => cron);
  assert.equal(termine.length, 1, termine.join("; "));
  assert.match(termine[0], /^\d+ \d+ \* \* \*$/);
});

for (const [ablaufName, ablauf, jobs] of [
  ["staging", STAGING, Object.values(STAGING.jobs)],
  ["Lasttest", LASTTEST, artJobs(LASTTEST).map(({ job }) => job)],
]) {
  test(`H3 Workflow: gibt jemand beim Start von „${ablaufName}“ in ein Textfeld eine fremde Adresse ein, kommt sie in keinem Job gegen Staging an`, () => {
    const fremd = "https://fremd.example.com";
    const { inputs: felder } = ablauf.on.workflow_dispatch;
    const textfelder = Object.entries(felder).filter(([, { type = "string" }]) => type === "string");
    const inputs = Object.fromEntries(textfelder.map(([name]) => [name, fremd]));
    const eingesetzt = textMitAusdruecken(JSON.stringify([ablauf.env ?? {}, jobs]), { inputs, github: { event: { inputs } } });
    assert.ok(jobs.length > 0, "der Ablauf hat Jobs gegen Staging");
    assert.ok(!eingesetzt.includes(fremd), "Staging hat nur die feste Adresse");
  });
}

test("H3 Workflow: jede Art liest Status-Token, Ersatz-Zugang, Ersatz-Adresse, Datenbankadresse, Metrik-Zugang und Render-Schluessel und nennt keine Adresse", () => {
  const jobs = artJobs(LASTTEST);
  assert.ok(jobs.length > 0, "der Ablauf „Lasttest“ kennt die Arten gegen Staging");
  for (const { art, job: lastlauf } of jobs) {
    const text = JSON.stringify(lastlauf);
    const geheim = [...new Set([...text.matchAll(/secrets\.(\w+)/g)].map((treffer) => treffer[1]))].sort();
    assert.deepEqual(geheim, ["RENDER_API_KEY", "STAGING_DATENBANK_URL", "STAGING_ERSATZ_ZUGANG", "STAGING_METRIK_TOKEN", "STAGING_METRIK_URL", "STAGING_STATUS_TOKEN"], `${art} liest kein Testtoken und keinen Telnyx-Schluessel`);
    assert.deepEqual([...new Set([...text.matchAll(/vars\.(\w+)/g)].map((treffer) => treffer[1]))], ["STAGING_ERSATZ_ADRESSE"], art);
    const { env, run } = lastlaufSchritt(lastlauf);
    for (const name of geheim) assert.equal(env[name], `\${{ secrets.${name} }}`, art);
    assert.equal(env.STAGING_ERSATZ_ADRESSE, "${{ vars.STAGING_ERSATZ_ADRESSE }}", art);
    assert.equal(run, "node scripts/last/staging.mjs k6", art);
    assert.ok(!/https?:\/\//.test(text), art);
    assert.ok(!/SKIP_TWILIO_SIGNATURE_CHECK|OUTBOUND_FROZEN|DEV_LOGIN/.test(text), art);
  }
});

test("H3 Lauf: Staging gleicher Stand, ohne echte Telefonie und am Ersatz angebunden, der Lauf geht gegen die feste Staging-Adresse und wird mit den Schwellen bewertet", async () => {
  const { stand, optionen } = aufbau();
  const ergebnis = await laufeOhneAbbruch(optionen);
  const { ressourcen, gueltig, ...gemessenVonK6 } = ergebnis.ergebnis;
  assert.deepEqual({ ergebnis: gemessenVonK6, urteil: ergebnis.urteil }, { ergebnis: GRUEN, urteil: { gruen: true, gruende: [] } });
  assert.equal(gueltig, true);
  assert.ok(ressourcen?.ersatz?.cpuProzent, "das Ergebnis nennt die CPU des Ersatzes, auch wenn sie nicht gemessen ist");
  const waehrendK6 = stand.anfragen.filter((anfrage) => anfrage.waehrendK6).map(({ url }) => url);
  const fuerDieMessung = (url) => url === `${ERSATZ}/status` || new URL(url).origin === UMGEBUNG.STAGING_METRIK_URL;
  assert.deepEqual(waehrendK6.filter((url) => !fuerDieMessung(url)), [], "nach den Vorabpruefungen fragt der Lauf nur noch /status des Ersatzes und die Servermesswerte ab");
  const istLogin = ({ url }) => url === `${STAGING_ADRESSE}/auth/login`;
  const statusAnfrage = stand.anfragen.find(({ url }) => url === `${STAGING_ADRESSE}/intern/status`);
  assert.equal(statusAnfrage.headers.authorization, `Bearer ${STATUS_TOKEN}`);
  for (const { url, redirect } of stand.anfragen.filter((anfrage) => !istLogin(anfrage))) assert.equal(redirect, "error", `kein Zugang folgt einer Umleitung an eine fremde Adresse: ${url}`);
  assert.equal(stand.anfragen.find(istLogin).redirect, "manual", "nur die Pruefung der Login-Weiterleitung liest location selbst");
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

const unerreichbar = async () => {
  throw new TypeError("fetch failed");
};

const ABBRUECHE = [
  ["Staging meldet echte Telefonie", { anrufe: "echt" }, /anrufe_nicht_belegt_ohne_echte_telefonie/],
  ["Staging meldet gesperrte Anrufe, die sich nicht messen lassen", { anrufe: "gesperrt" }, /anrufe_nicht_belegt_ohne_echte_telefonie/],
  ["Staging meldet die Anruflage gar nicht", { anrufe: null }, /anrufe_nicht_belegt_ohne_echte_telefonie/],
  [
    "Staging leitet den Login an echtes WorkOS",
    { loginAntwort: () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ECHTES_WORKOS}/user_management/authorize?client_id=c` } }) },
    /Staging-Lastlauf abgebrochen: ersatz_nicht_angebunden/,
  ],
  ["Staging leitet den Login gar nicht weiter", { loginAntwort: () => new Response("", { status: HTTP_OK }) }, /Staging-Lastlauf abgebrochen: ersatz_nicht_angebunden/],
];

for (const [name, abweichung, grund] of ABBRUECHE) {
  test(`SG-30 Staging-Lastlauf bricht vor dem ersten Request des Laufs ab und verstellt am Ersatz nichts: ${name}`, async () => {
    const { stand, ersatz, optionen } = aufbau(abweichung);
    await assert.rejects(fuehreMitRenderAus(optionen), grund);
    assert.deepEqual(ersatz.werte(), VOM_LETZTEN_LAUF);
    assert.deepEqual(stand.k6, []);
  });
}

for (const [name, ersatzStatus] of [
  ["antwortet mit 500", () => new Response("{}", { status: HTTP_SERVERFEHLER })],
  ["antwortet ohne JSON", () => new Response("kein json", { status: HTTP_OK })],
  ["ist nicht erreichbar", unerreichbar],
]) {
  test(`SG-30 Staging-Lastlauf bricht vor dem ersten Request des Laufs ab: der Status des Ersatzes ${name}`, async () => {
    const { stand, optionen } = aufbau({ ersatzStatus });
    await assert.rejects(fuehreMitRenderAus(optionen), /Staging-Lastlauf abgebrochen: ersatz_nicht_erreichbar/);
    assert.deepEqual(stand.k6, []);
  });
}

test("H3 Vorabpruefung: leitet Staging den Login an denselben Ursprung des Ersatzes in anderer Schreibweise, gilt das als Ersatz und k6 startet", async () => {
  const andereSchreibweise = "https://Ersatz-Last.Example.invalid:443";
  const loginAntwort = () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${andereSchreibweise}/user_management/authorize?client_id=c` } });
  const { stand, optionen } = aufbau({ loginAntwort });
  const ergebnis = await laufeOhneAbbruch(optionen);
  assert.deepEqual(ergebnis.urteil, { gruen: true, gruende: [] });
  assert.equal(stand.k6.length, 1, "Grossbuchstaben im Host und der Standardport 443 machen den Ersatz nicht zu einem fremden Ursprung");
});

for (const adresse of ["http://ersatz-last.example.invalid", "https://nutzer:passwort@ersatz-last.example.invalid", "keine adresse"]) {
  test(`SG-30 Abbruch: die Ersatz-Adresse ${adresse} ist unerlaubt, kein Request und kein k6`, async () => {
    const { stand, optionen } = aufbau();
    const umgebung = { ...UMGEBUNG, STAGING_ERSATZ_ADRESSE: adresse };
    await assert.rejects(fuehreMitRenderAus({ ...optionen, umgebung }), /Staging-Lastlauf abgebrochen: ersatz_adresse_unerlaubt/);
    assert.deepEqual(stand.urls, []);
    assert.deepEqual(stand.k6, []);
  });
}

test("H3 Abbruch: ist Staging nicht erreichbar, laeuft kein k6", async () => {
  const { stand, optionen } = aufbau();
  await assert.rejects(fuehreMitRenderAus({ ...optionen, abfrage: unerreichbar }), /staging_nicht_erreichbar/);
  assert.deepEqual(stand.k6, []);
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

const CPU_TAKT_MS = 10_000;
const NACHLAUF_MS = 60_000;
const RUHE_RUNDEN = 20;
const MESSUNG_UNERREICHBAR = "unerreichbar";
const MESSUNG_SERVERFEHLER = "serverfehler";
const MESSUNG_OHNE_JSON = "ohne-json";

const RUHENDER_RECHNER = () => [{ model: "erfunden", speed: 1, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }];

const ruhe = async () => {
  for (let runde = 0; runde < RUHE_RUNDEN; runde += 1) await new Promise((weiter) => setImmediate(weiter));
};

function messAntwort(wert) {
  if (wert === MESSUNG_UNERREICHBAR) return Promise.reject(new TypeError("fetch failed"));
  if (wert === MESSUNG_SERVERFEHLER) return new Response(JSON.stringify({ cpu: 77 }), { status: HTTP_SERVERFEHLER });
  if (wert === MESSUNG_OHNE_JSON) return new Response("kein json", { status: HTTP_OK });
  return mitCpuAnzahl({ cpu: wert });
}

function cpuAufbau(t, { messwert, takteMs, k6Fehler }) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const stand = { vorab: true, messungen: [], fristen: [] };
  const grund = aufbau();
  const abfrage = async (url, anfrage) => {
    const adresse = new URL(url);
    if (adresse.origin === ERSATZ && adresse.pathname === "/status" && !stand.vorab) {
      const wert = messwert(stand.messungen.length);
      stand.messungen.push(wert);
      stand.fristen.push(anfrage?.signal instanceof AbortSignal);
      return messAntwort(wert);
    }
    return grund.optionen.abfrage(url, anfrage);
  };
  const fuehreAus = async (befehl, konfiguration) => {
    grund.stand.k6.push({ befehl, konfiguration });
    stand.vorab = false;
    for (const ms of takteMs) {
      t.mock.timers.tick(ms);
      await ruhe();
    }
    if (k6Fehler) throw k6Fehler;
    return GRUEN;
  };
  return { stand, k6: grund.stand.k6, optionen: { ...grund.optionen, abfrage, fuehreAus, kerne: RUHENDER_RECHNER } };
}

async function nachlauf(t, stand) {
  const vorher = stand.messungen.length;
  t.mock.timers.tick(NACHLAUF_MS);
  await ruhe();
  assert.equal(stand.messungen.length, vorher, "nach dem k6-Aufruf fragt der Zeitgeber /status nicht mehr ab");
}

const ersatzCpuVon = ({ ergebnis }) => ergebnis.ressourcen?.ersatz.cpuProzent;

test("H2 CPU: eine unerreichbare, fehlerhafte oder unlesbare Antwort zaehlt nicht als Messung und macht den Lauf nicht rot", async (t) => {
  const folge = [MESSUNG_UNERREICHBAR, 20, MESSUNG_SERVERFEHLER, 40, MESSUNG_OHNE_JSON, 60];
  const takteMs = Array.from({ length: folge.length }, () => CPU_TAKT_MS);
  const { stand, optionen } = cpuAufbau(t, { messwert: (stelle) => folge[stelle % folge.length], takteMs });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(ersatzCpuVon(lauf), { durchschnitt: 40, hoechst: 60, messungen: 3 });
  assert.ok(stand.fristen.every(Boolean), "jeder Abruf von /status hat eine Frist");
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
  await nachlauf(t, stand);
});

test("H2 CPU: scheitert der k6-Aufruf, endet der Zeitgeber trotzdem", async (t) => {
  const { stand, optionen } = cpuAufbau(t, { messwert: () => 30, takteMs: [CPU_TAKT_MS], k6Fehler: new Error("k6 abgebrochen") });
  await assert.rejects(fuehreMitRenderAus(optionen), /k6 abgebrochen/);
  assert.ok(stand.messungen.length >= 1, "waehrend k6 lief, wurde gemessen");
  await nachlauf(t, stand);
});
