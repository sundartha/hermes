import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { ANTEILE } from "../../scripts/last/arten.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { jsonAntwort, KASSE_BEZAHLEN, KASSE_OEFFNEN, kassenWege } from "./kasse-attrappe.mjs";

const STAGING = new URL(STAGING_ADRESSE).origin;
const ERSATZ = "https://ersatz-bestand.example.invalid";
const START_MS = 1_800_000_000_000;
const MS_JE_SEKUNDE = 1000;
const SEKUNDEN_JE_MINUTE = 60;
const SEKUNDEN_JE_STUNDE = 3600;
const PROZENT = 100;
const ANRUFLISTE_TAKT_S = 4;
const EINGEHEND_GESPRAECH_MS = 12_000;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_NICHT_ERLAUBT = 401;
const HTTP_UNBEKANNT = 404;
const HTTP_KONFLIKT = 409;
const SITZUNGS_COOKIE = "__Host-session";
const SITZUNG = "sitzung-bestand-wert";
const MCP_ZUGRIFF = "mcp-zugriff-bestand-wert";
const MCP_CODE = "mcp-code-bestand";
const EIGENE_NUMMER = "+493012345600";
const ZIELNUMMER_FORM = /^\+49151\d{8}$/;
const SOLL = Object.freeze({ S1: { kunden: 1000, anrufe: 50 }, S2: { kunden: 10_000, anrufe: 50 }, S3: { kunden: 100_000, anrufe: 5 } });
const ZWEITER_TEIL = 1;
const DRITTE_ITERATION = 3;

function bestandKonfig(stufe, eintrag) {
  return {
    bestand: { stufe, anrufe: SOLL[stufe].anrufe, ...eintrag },
    ziele: [STAGING_ADRESSE],
    ersatz: ERSATZ,
    ersatzZugang: ERSATZ_ZUGANG_TESTWERT,
  };
}

const stufenModul = await import("../../scripts/last/bestand-stufen.mjs").catch(() => ({}));
const { ANRUF_DAUER_S, GESPRAECH_MS_HOECHSTENS, GLEICHZEITIG, JOB_FRIST_MIN, KUNDE_GRUNDDAUER_S, LAUFZEIT_TEIL_S } = stufenModul;
const STUFEN = stufenModul.STUFEN ?? {};

function stufenFunktion(name) {
  assert.equal(typeof stufenModul[name], "function", `scripts/last/bestand-stufen.mjs exportiert ${name}`);
  return stufenModul[name];
}

const teileVon = (stufe) => stufenFunktion("teileVon")(stufe);
const szenarioFuer = (auswahl) => stufenFunktion("szenarioFuer")(auswahl);

globalThis.__k6 = { antwort: null, zaehler: [], trends: [], schlafe: undefined, exec: { scenario: { name: "bestand", iterationInTest: 0 }, vu: { idInTest: 1, iterationInScenario: 0 } } };
globalThis.__ENV = { LAST_KONFIG: "k", LAST_ERGEBNIS: "e" };
register("./k6-module-attrappe.mjs", import.meta.url);
const k6 = globalThis.__k6;

async function ladeEintrag(stufe, eintrag, laden) {
  globalThis.open = () => JSON.stringify(bestandKonfig(stufe, eintrag));
  return { modul: await laden(), eintrag, stufe, anrufe: SOLL[stufe].anrufe };
}

async function ladeAblauf(stufe, stelle, laden) {
  const { anrufe } = SOLL[stufe];
  if (typeof stufenModul.teileVon !== "function") return { modul: { options: { scenarios: {} } }, eintrag: { teil: stelle, kundenAb: 0, kunden: 1 }, stufe, anrufe };
  return ladeEintrag(stufe, teileVon(stufe)[stelle], laden);
}

const ABLAUF_S1 = await ladeAblauf("S1", 0, () => import("../../scripts/last/ablaeufe.js?bestand=S1-erster"));
const ABLAUF_S2_ZWEITER = await ladeAblauf("S2", ZWEITER_TEIL, () => import("../../scripts/last/ablaeufe.js?bestand=S2-zweiter"));
const LETZTER_TEIL_S3 = typeof stufenModul.teileVon === "function" ? teileVon("S3").length - 1 : 0;
const ABLAUF_S3_LETZTER = await ladeAblauf("S3", LETZTER_TEIL_S3, () => import("../../scripts/last/ablaeufe.js?bestand=S3-letzter"));
const ERSTER_TEIL_NACH_S1 = Object.freeze({ teil: 0, kundenAb: SOLL.S1.kunden, kunden: 40 });
const ABLAUF_S2_NACH_S1 = await ladeEintrag("S2", ERSTER_TEIL_NACH_S1, () => import("../../scripts/last/ablaeufe.js?bestand=S2-nach-S1"));
const ABLAUF_S1_NUR_AUSGEHEND = await ladeEintrag("S1", { teil: 0, kundenAb: 0, kunden: SOLL.S1.kunden, eingehendProzent: 0 }, () => import("../../scripts/last/ablaeufe.js?bestand=S1-nur-ausgehend"));
const kundenwegModul = await import("../../scripts/last/kundenweg.js");

function bestandEmail(nummer) {
  assert.equal(typeof kundenwegModul.bestandEmail, "function", "scripts/last/kundenweg.js exportiert bestandEmail");
  return kundenwegModul.bestandEmail(nummer);
}

const DAUER_EINHEIT = Object.freeze({ s: 1, m: SEKUNDEN_JE_MINUTE, h: SEKUNDEN_JE_STUNDE });

function sekundenVon(dauer) {
  if (typeof dauer === "number") return dauer;
  const teile = [...String(dauer).matchAll(/(\d+)([hms])/g)];
  assert.ok(teile.length > 0, `maxDuration ${dauer} ist eine k6-Dauer`);
  return teile.reduce((summe, [, zahl, einheit]) => summe + Number(zahl) * DAUER_EINHEIT[einheit], 0);
}

const antwortK6 = (status, { body = "", headers = {}, cookies = {} } = {}) => ({ status, body, headers, cookies, timings: { duration: 1 } });
const json = (wert, status = HTTP_OK) => antwortK6(status, { body: JSON.stringify(wert), headers: { "Content-Type": "application/json" } });
const weiter = (ziel, cookies = {}) => antwortK6(HTTP_WEITERLEITUNG, { headers: { Location: ziel }, cookies });
const alsCookies = (paare) => Object.fromEntries(Object.entries(paare).map(([name, value]) => [name, [{ name, value }]]));
const kleinKopf = (kopf) => Object.fromEntries(Object.entries(kopf ?? {}).map(([name, wert]) => [name.toLowerCase(), String(wert)]));
const rpc = (structuredContent) => json({ jsonrpc: "2.0", id: 1, result: { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] } });
const istAngemeldet = (kopf) => String(kopf.cookie ?? "").includes(`${SITZUNGS_COOKIE}=${SITZUNG}`);
const mitSitzung = (kopf, arbeit) => (istAngemeldet(kopf) ? arbeit() : antwortK6(HTTP_NICHT_ERLAUBT));

function anrufListe(welt, stand, jetztMs) {
  const eingehend = stand.eingehend.map((anruf, stelle) => ({
    id: `call_eingehend_${stelle}`,
    direction: "inbound",
    counterparty: anruf.von,
    status: jetztMs - anruf.abMs >= welt.eingehendFertigNachMs(stelle) ? "completed" : "in_progress",
  }));
  const ausgehend = stand.ausgehend.map((ziel, stelle) => ({ id: `call_ausgehend_${stelle}`, direction: "outbound", counterparty: ziel, status: "completed" }));
  return [...eingehend, ...ausgehend];
}

function mcpWerkzeuge(welt, stand, jetzt) {
  return {
    place_call: (argumente) => {
      stand.ausgehend.push(argumente.to);
      return rpc({ call_id: `call_ausgehend_${stand.ausgehend.length - 1}`, status: "dialing" });
    },
    get_call_status: (argumente) => rpc({ call_id: argumente.call_id, status: "completed" }),
    get_call_result: (argumente) => rpc({ call_id: argumente.call_id, result_summary: "erledigt", result_pending: false, objective_achieved: true }),
    list_calls: () => rpc({ calls: anrufListe(welt, stand, jetzt()) }),
  };
}

function mcpWeg(werkzeuge) {
  return ({ kopf, koerper }) => {
    if (kopf.authorization !== `Bearer ${MCP_ZUGRIFF}`) return antwortK6(HTTP_NICHT_ERLAUBT);
    const nachricht = JSON.parse(koerper);
    const werkzeug = werkzeuge[nachricht.params?.name];
    return werkzeug ? werkzeug(nachricht.params.arguments) : antwortK6(HTTP_UNBEKANNT);
  };
}

function eingehendWeg(stand, jetzt) {
  return ({ kopf, koerper }) => {
    if (kopf.authorization !== `Bearer ${ERSATZ_ZUGANG_TESTWERT}`) return antwortK6(HTTP_NICHT_ERLAUBT);
    const { from, to } = JSON.parse(koerper);
    stand.eingehend.push({ von: from, an: to, abMs: jetzt() });
    return json({ data: { call_sid: `sid-eingehend-${stand.eingehend.length}` } });
  };
}

function anmeldeWege() {
  const oidc = { issuer: ERSATZ, authorization_endpoint: `${ERSATZ}/oauth/authorize`, token_endpoint: `${ERSATZ}/oauth/token` };
  const mcpAusstellen = ({ url }) => {
    const ziel = new URL(url.searchParams.get("redirect_uri"));
    ziel.searchParams.set("code", MCP_CODE);
    return weiter(ziel.href);
  };
  return {
    [`GET ${STAGING}/auth/login`]: () => weiter(`${ERSATZ}/user_management/authorize?client_id=client_staging`, alsCookies({ oauth_state: "zustand" })),
    [`GET ${ERSATZ}/user_management/authorize`]: () => weiter(`${STAGING}/auth/callback?code=workos-code&state=zustand`),
    [`GET ${STAGING}/auth/callback`]: () => weiter("/app/", alsCookies({ [SITZUNGS_COOKIE]: SITZUNG })),
    ...kassenWege({ staging: STAGING, ersatz: ERSATZ, zugang: ERSATZ_ZUGANG_TESTWERT, istAngemeldet }),
    [`GET ${STAGING}/api/self-service/state`]: ({ kopf }) => mitSitzung(kopf, () => json({ agent: { numberStatus: "active", number: EIGENE_NUMMER } })),
    [`GET ${STAGING}/.well-known/oauth-protected-resource`]: () => json({ resource: `${STAGING}/mcp`, authorization_servers: [ERSATZ] }),
    [`GET ${ERSATZ}/.well-known/openid-configuration`]: () => json(oidc),
    [`GET ${ERSATZ}/oauth/authorize`]: mcpAusstellen,
    [`POST ${ERSATZ}/oauth/token`]: () => json({ access_token: MCP_ZUGRIFF, token_type: "Bearer" }),
  };
}

function baueWelt(t, welt, stand) {
  const uhr = { vergangenMs: 0 };
  const jetzt = () => START_MS + uhr.vergangenMs;
  const wege = {
    ...anmeldeWege(),
    [`POST ${STAGING}/mcp`]: mcpWeg(mcpWerkzeuge(welt, stand, jetzt)),
    [`POST ${ERSATZ}/ersatz/eingehend`]: eingehendWeg(stand, jetzt),
    ...welt.andereWege,
  };
  k6.antwort = (...argumente) => {
    const [methode, adresse, koerper, optionen] = argumente;
    const url = new URL(adresse, STAGING);
    const anfrage = { methode, url, koerper, kopf: kleinKopf(optionen?.headers) };
    stand.anfragen.push(anfrage);
    const weg = wege[`${methode} ${url.origin}${url.pathname}`];
    return weg ? weg(anfrage) : antwortK6(HTTP_UNBEKANNT);
  };
  k6.schlafe = (sekunden) => {
    uhr.vergangenMs += sekunden * MS_JE_SEKUNDE;
    t.mock.timers.tick(sekunden * MS_JE_SEKUNDE);
  };
}

const szenarienVon = (ablauf) => ablauf.modul.options.scenarios;

const STANDARD_WELT = Object.freeze({ eingehendFertigNachMs: () => EINGEHEND_GESPRAECH_MS });

function laufeBestandskunde(t, { ablauf, iteration, welt = STANDARD_WELT }) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: START_MS });
  const zeilen = [];
  t.mock.method(console, "error", (zeile) => zeilen.push(String(zeile)));
  t.mock.method(console, "log", () => undefined);
  k6.zaehler = [];
  k6.trends = [];
  const eintraege = Object.entries(szenarienVon(ablauf));
  assert.equal(eintraege.length, 1, "mit Bestand-Konfiguration hat der Treiber genau ein Szenario");
  const [[szenarioName, szenario]] = eintraege;
  k6.exec.scenario.name = szenarioName;
  k6.exec.scenario.iterationInTest = iteration;
  const stand = { anfragen: [], ausgehend: [], eingehend: [] };
  baueWelt(t, welt, stand);
  const name = szenario?.exec;
  assert.equal(typeof ablauf.modul[name], "function", `das Bestand-Szenario nennt eine exportierte Funktion des Treibers, war ${name}`);
  ablauf.modul[name]();
  const zaehler = (metrik) => k6.zaehler.filter(([eintrag, wert]) => eintrag === metrik && wert > 0).reduce((summe, [, wert]) => summe + wert, 0);
  return { stand, zeilen, zaehler };
}

const loginHinweise = (stand) => stand.anfragen.map(({ url }) => url.searchParams.get("login_hint")).filter((wert) => wert !== null);
const zielnummern = (stand) => [...stand.ausgehend, ...stand.eingehend.map((anruf) => anruf.von)];
const eingehendSoll = (anrufe) => (anrufe * ANTEILE.eingehendProzent) / PROZENT;

for (const [stufe, soll] of Object.entries(SOLL)) {
  test(`Bestand H1: Stufe ${stufe} hat ${soll.kunden} Kunden mit je ${soll.anrufe} Anrufen`, () => {
    assert.equal(STUFEN[stufe]?.kunden, soll.kunden, `${stufe} legt ${soll.kunden} Kunden an`);
    assert.equal(STUFEN[stufe]?.anrufe, soll.anrufe, `${stufe} legt je Kunde ${soll.anrufe} Anrufversuche an`);
  });

  test(`Bestand H1: die Teile von ${stufe} decken die Kunden 0 bis ${soll.kunden - 1} lueckenlos und ohne Ueberlappung ab`, () => {
    const teile = teileVon(stufe);
    assert.ok(teile.length > 0, `${stufe} hat mindestens einen Teil`);
    assert.equal(new Set(teile.map((eintrag) => eintrag.teil)).size, teile.length, "jeder Teil hat eine eigene Nummer");
    let naechster = 0;
    for (const eintrag of teile) {
      assert.equal(eintrag.kundenAb, naechster, `Teil ${eintrag.teil} beginnt direkt nach dem vorigen bei Kunde ${naechster}`);
      assert.ok(eintrag.kunden > 0, `Teil ${eintrag.teil} hat Kunden`);
      naechster += eintrag.kunden;
    }
    assert.equal(naechster, soll.kunden, `die Teile von ${stufe} enden genau bei Kunde ${soll.kunden - 1}`);
  });

  test(`Bestand H1: jeder Teil von ${stufe} schafft seine Kunden bei der festen Gleichzeitigkeit innerhalb der Laufzeitgrenze von k6`, () => {
    const dauerJeKundeS = KUNDE_GRUNDDAUER_S + soll.anrufe * ANRUF_DAUER_S;
    for (const eintrag of teileVon(stufe)) {
      const brauchtS = (eintrag.kunden * dauerJeKundeS) / GLEICHZEITIG;
      assert.ok(brauchtS <= LAUFZEIT_TEIL_S, `Teil ${eintrag.teil} von ${stufe} braucht ${brauchtS} s, die Grenze ist ${LAUFZEIT_TEIL_S} s`);
    }
  });

  test(`Bestand H1: das k6-Szenario je Teil von ${stufe} verteilt genau die Kunden des Teils auf hoechstens so viele VUs wie gleichzeitig erlaubt`, () => {
    for (const eintrag of teileVon(stufe)) {
      const szenario = szenarioFuer(eintrag);
      assert.equal(szenario.executor, "shared-iterations");
      assert.equal(szenario.iterations, eintrag.kunden, `Teil ${eintrag.teil} hat so viele Iterationen wie Kunden`);
      assert.equal(szenario.vus, Math.min(GLEICHZEITIG, eintrag.kunden));
      assert.equal(sekundenVon(szenario.maxDuration), LAUFZEIT_TEIL_S, "maxDuration ist die Laufzeitgrenze je Teil");
      assert.equal(szenario.exec, "bestandskunde");
    }
  });
}

test("Bestand H1: die Laufzeitgrenze von k6 liegt mit Reserve unter der Frist des Teil-Jobs", () => {
  assert.ok(LAUFZEIT_TEIL_S < JOB_FRIST_MIN * SEKUNDEN_JE_MINUTE, `k6 endet nach ${LAUFZEIT_TEIL_S} s, der Job nach ${JOB_FRIST_MIN} min`);
});

test("Bestand H1: die Dauer je Anruf deckt die vorausgesetzte Gespraechsdauer und den Takt der Anrufliste", () => {
  assert.ok(ANRUF_DAUER_S * MS_JE_SEKUNDE >= GESPRAECH_MS_HOECHSTENS + ANRUFLISTE_TAKT_S * MS_JE_SEKUNDE, `${ANRUF_DAUER_S} s je Anruf`);
});

test("Bestand H1: die Kennung eines Testkunden ist k6-bestand mit seiner laufenden Nummer", () => {
  assert.equal(bestandEmail(0), "k6-bestand-0@last.invalid");
  assert.equal(bestandEmail(SOLL.S3.kunden - 1), "k6-bestand-99999@last.invalid");
});

test("Bestand H1: mit Bestand-Konfiguration laeuft genau das Szenario des Teils und kein Szenario aus C", () => {
  for (const ablauf of [ABLAUF_S1, ABLAUF_S2_ZWEITER, ABLAUF_S3_LETZTER]) {
    const szenarien = Object.values(szenarienVon(ablauf));
    assert.equal(szenarien.length, 1, "genau ein Szenario je Teil");
    assert.deepEqual(szenarien[0], szenarioFuer(ablauf.eintrag));
  }
});

test("Bestand H1: ein Bestandskunde meldet sich mit k6-bestand-<kundenAb + Iteration> an, schliesst das Abo ab, holt das MCP-Token und ruft an", (t) => {
  const iteration = DRITTE_ITERATION;
  const { stand, zeilen, zaehler } = laufeBestandskunde(t, { ablauf: ABLAUF_S2_ZWEITER, iteration });
  const email = `k6-bestand-${ABLAUF_S2_ZWEITER.eintrag.kundenAb + iteration}@last.invalid`;
  assert.ok(ABLAUF_S2_ZWEITER.eintrag.kundenAb > 0, "der zweite Teil beginnt nicht bei Kunde 0");
  assert.deepEqual(zeilen, [], "der Gutfall schreibt keine Fehlerzeile");
  const hinweise = loginHinweise(stand);
  assert.ok(hinweise.length >= 2, "Login bei Hermes und MCP-Anmeldung nennen beide die E-Mail");
  assert.deepEqual([...new Set(hinweise)], [email], `der Kunde meldet sich als ${email} an`);
  assert.ok(stand.anfragen.some(({ url }) => url.pathname === KASSE_BEZAHLEN), "der Kunde bezahlt das Abo");
  assert.ok(stand.anfragen.some(({ url }) => url.pathname === "/oauth/token"), "der Kunde holt das MCP-Token");
  assert.equal(zaehler("ablauf_fehler"), 0);
});

test("Bestand: hat ein Kunde sein Abo schon, weil der Teil neu gestartet wurde, zahlt er nicht noch einmal und ruft ohne Fehlerzeile weiter an", (t) => {
  const aboVorhanden = { [`POST ${STAGING}${KASSE_OEFFNEN}`]: () => jsonAntwort({ error: "subscription_exists", zustand: "aktiv" }, HTTP_KONFLIKT) };
  const { stand, zeilen, zaehler } = laufeBestandskunde(t, { ablauf: ABLAUF_S2_ZWEITER, iteration: 0, welt: { ...STANDARD_WELT, andereWege: aboVorhanden } });
  assert.deepEqual(zeilen, []);
  assert.ok(!stand.anfragen.some(({ url }) => url.pathname === KASSE_BEZAHLEN), "kein zweiter Kauf");
  assert.equal(zielnummern(stand).length, SOLL.S2.anrufe, "der Kunde macht alle seine Anrufe");
  assert.equal(zaehler("ablauf_fehler"), 0);
});

test("Bestand Stufen: setzt S2 auf den 1000 Kunden von S1 auf, meldet sich als erster k6-bestand-1000 an und kein vorhandener Kunde noch einmal", (t) => {
  for (let iteration = 0; iteration < ERSTER_TEIL_NACH_S1.kunden; iteration += 1) {
    const { stand } = laufeBestandskunde(t, { ablauf: ABLAUF_S2_NACH_S1, iteration });
    assert.deepEqual([...new Set(loginHinweise(stand))], [`k6-bestand-${SOLL.S1.kunden + iteration}@last.invalid`]);
  }
});

test("Bestand Stufen: k6 legt genau so viele Kunden an, wie der Teil nennt, und nicht mehr gleichzeitig, als es Kunden sind", () => {
  const [szenario] = Object.values(szenarienVon(ABLAUF_S2_NACH_S1));
  assert.equal(szenario.iterations, ERSTER_TEIL_NACH_S1.kunden);
  assert.equal(szenario.vus, ERSTER_TEIL_NACH_S1.kunden);
});

for (const ablauf of [ABLAUF_S1, ABLAUF_S3_LETZTER]) {
  const { stufe, anrufe } = ablauf;
  test(`Bestand H1: ein Kunde von ${stufe} macht genau ${anrufe} Anrufversuche, davon ${eingehendSoll(anrufe)} eingehend nach der Regel aus C`, (t) => {
    const { stand, zeilen, zaehler } = laufeBestandskunde(t, { ablauf, iteration: 0 });
    assert.deepEqual(zeilen, [], "der Gutfall schreibt keine Fehlerzeile");
    assert.equal(stand.ausgehend.length + stand.eingehend.length, anrufe, `${anrufe} Anrufversuche je Kunde`);
    assert.equal(stand.eingehend.length, eingehendSoll(anrufe), `${ANTEILE.eingehendProzent} Prozent der Anrufe kommen ueber den Ersatz herein`);
    assert.ok(stand.eingehend.every((anruf) => anruf.an === EIGENE_NUMMER), "der Ersatz ruft die eigene Nummer des Kunden an");
    assert.equal(zaehler("anrufe_gestartet"), anrufe, "jeder Anrufversuch zaehlt als gestartet");
    assert.equal(zaehler("anrufe_beendet"), anrufe, "jeder abgeschlossene Anruf zaehlt als beendet");
  });
}

test("Bestand im Nachbau: mit einem Anteil von 0 Prozent eingehend ruft ein Kunde von S1 genau 50-mal selbst an und wird nie angerufen", (t) => {
  const { stand, zeilen } = laufeBestandskunde(t, { ablauf: ABLAUF_S1_NUR_AUSGEHEND, iteration: 0 });
  assert.deepEqual(zeilen, [], "der Gutfall schreibt keine Fehlerzeile");
  assert.deepEqual({ ausgehend: stand.ausgehend.length, eingehend: stand.eingehend.length }, { ausgehend: SOLL.S1.anrufe, eingehend: 0 });
});

test("Bestand H1: jeder Anruf geht an eine eigene Zielnummer, ueber alle Anrufe eines Kunden und ueber Kunden und Teile hinweg", (t) => {
  const laeufe = [
    { ablauf: ABLAUF_S1, iteration: 0 },
    { ablauf: ABLAUF_S1, iteration: 1 },
    { ablauf: ABLAUF_S2_ZWEITER, iteration: 0 },
    { ablauf: ABLAUF_S3_LETZTER, iteration: ABLAUF_S3_LETZTER.eintrag.kunden - 1 },
  ];
  const alleNummern = [];
  for (const { ablauf, iteration } of laeufe) {
    const nummern = zielnummern(laufeBestandskunde(t, { ablauf, iteration }).stand);
    assert.equal(nummern.length, ablauf.anrufe, `Kunde ${ablauf.eintrag.kundenAb + iteration} hat alle Anrufe`);
    assert.ok(nummern.every((nummer) => ZIELNUMMER_FORM.test(nummer)), `Zielnummern sind Mobilnummern mit 8 Stellen, waren ${nummern.join(", ")}`);
    assert.equal(new Set(nummern).size, nummern.length, `Kunde ${ablauf.eintrag.kundenAb + iteration} ruft jede Zielnummer nur einmal, waren ${nummern.join(", ")}`);
    alleNummern.push(...nummern);
  }
  assert.equal(new Set(alleNummern).size, alleNummern.length, "keine Zielnummer kommt bei zwei Kunden vor");
});

test("Bestand H1: ein weiterer eingehender Anruf zaehlt erst als beendet, wenn er selbst endet, nicht weil ein frueherer schon fertig ist", (t) => {
  const nurDerErsteEndet = { eingehendFertigNachMs: (stelle) => (stelle === 0 ? EINGEHEND_GESPRAECH_MS : Number.POSITIVE_INFINITY) };
  const { anrufe } = ABLAUF_S1;
  const { stand, zaehler } = laufeBestandskunde(t, { ablauf: ABLAUF_S1, iteration: 0, welt: nurDerErsteEndet });
  assert.ok(stand.eingehend.length > 1, "der Kunde wird mehr als einmal angerufen");
  const ausgehend = anrufe - stand.eingehend.length;
  assert.equal(zaehler("anrufe_beendet"), ausgehend + 1, `beendet sind die ${ausgehend} ausgehenden und nur der erste eingehende Anruf`);
});
