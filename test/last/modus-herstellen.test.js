import assert from "node:assert/strict";
import { test } from "node:test";

import { STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import {
  ABGEBROCHEN,
  adresseAmDienst,
  adresseVonAussen,
  GRENZEN,
  GRUPPE_ECHT,
  GRUPPE_LAST,
  KEINE_ANTWORT,
  LAST,
  NORMAL,
  OHNE_JSON,
  pruefeOhneWerte,
  rufeAuf,
  SKALIEREN,
  starteRender,
  stelleHer,
  WERTE_GRENZEN,
  WERTE_LAST,
  zugaengeFuer,
} from "./modus-welt.js";

const ARTEN_OHNE_GRENZEN = ["kurz", "last", "spitze", "stress", "dauer", "ausfall", "aufraeumen"];
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_ZU_VIELE = 429;
const HTTP_SERVERFEHLER = 500;
const WERT = `/services/${STAGING_DIENST}/env-vars`;
const AUFTRAG_LAST = Object.freeze({ modus: "last", art: "kurz" });
const AUFTRAG_GRENZEN = Object.freeze({ modus: "last", art: "grenzen" });
const AUFTRAG_SKALIEREN = Object.freeze({ modus: "last", art: "skalieren" });
const AUFTRAG_NORMAL = Object.freeze({ modus: "normal" });

function pruefeNieBeideGruppen({ verknuepftNachher }) {
  for (const gruppen of verknuepftNachher) assert.ok(gruppen.length < 2, `zwischen zwei Anfragen sind zugleich verknüpft: ${gruppen.join(", ")}`);
}

function pruefeUmgestellt(render, { ausgabe, ziel }) {
  assert.deepEqual(render.stand(), ziel);
  assert.equal(render.auftraege().length, render.aenderungen().length === 0 ? 0 : 1, "ausgeliefert wird einmal, und nur wenn sich etwas geändert hat");
  pruefeNieBeideGruppen(render);
  pruefeOhneWerte(ausgabe);
}

async function stelltUm(render, auftrag, ziel) {
  const { fehler, ausgabe } = await stelleHer(render, auftrag);
  assert.equal(fehler, undefined);
  pruefeUmgestellt(render, { ausgabe, ziel });
  return ausgabe;
}

async function programmStelltUm(render, { argumente, art, ziel }) {
  const { code, stdout, stderr } = await rufeAuf(render, argumente, art);
  assert.equal(code, 0, `das Programm endet grün, war: ${stderr}`);
  pruefeUmgestellt(render, { ausgabe: stdout + stderr, ziel });
}

function pruefeAbbruch(render, { code, stdout, stderr }) {
  assert.match(stderr, ABGEBROCHEN);
  assert.equal(stderr.trim().split("\n").length, 1, `die Meldung ist eine Zeile, war: ${stderr}`);
  assert.equal(code, 1);
  assert.deepEqual(render.aenderungen(), [], "bei Render wird nichts verändert");
  assert.deepEqual(render.auftraege(), [], "es wird nichts ausgeliefert");
  pruefeOhneWerte(stdout + stderr);
}

function pruefeAblehnung(render, fehler) {
  assert.equal(fehler?.name, "LastlaufAbbruch", `der Aufruf wird abgelehnt, war: ${fehler}`);
  assert.match(fehler.message, ABGEBROCHEN);
  assert.deepEqual(render.aenderungen(), [], "bei Render wird nichts verändert");
  assert.deepEqual(render.auftraege(), [], "es wird nichts ausgeliefert");
}

test("Modus-Befehl last: das Programm stellt Staging mit der ART aus der Umgebung um und endet grün", async (t) => {
  await programmStelltUm(await starteRender(t), { argumente: ["last"], art: "kurz", ziel: LAST });
});

test("Modus-Befehl normal: das Programm stellt Staging ohne ART zurück und endet grün", async (t) => {
  await programmStelltUm(await starteRender(t, { start: LAST }), { argumente: ["normal"], ziel: NORMAL });
});

for (const art of ARTEN_OHNE_GRENZEN) {
  test(`Lastmodus für ${art}: aus dem Normalmodus wird staging-last statt staging-echt verknüpft, die Lastwerte stehen am Dienst, alles andere bleibt`, async (t) => {
    const render = await starteRender(t);
    const ausgabe = await stelltUm(render, { modus: "last", art }, LAST);
    const geaendert = Object.keys(LAST.werte).filter((name) => LAST.werte[name] !== NORMAL.werte[name]);
    for (const name of [...geaendert, GRUPPE_LAST, GRUPPE_ECHT]) assert.ok(ausgabe.includes(name), `die Ausgabe nennt ${name}, war: ${ausgabe}`);
  });
}

test("Lastmodus für grenzen: Grenzen der Produktion, höchstens 3 Anrufe je Ziel und zwei Instanzen", async (t) => {
  const render = await starteRender(t);
  await stelltUm(render, AUFTRAG_GRENZEN, GRENZEN);
});

test("Lastmodus für skalieren: Lastwerte und zwei Server, und das automatische Skalieren bleibt noch aus", async (t) => {
  const render = await starteRender(t);
  await stelltUm(render, AUFTRAG_SKALIEREN, SKALIEREN);
  assert.equal(render.laufendeServer(), 2);
  assert.equal(render.skalierung(), undefined, "an ist es erst nach den Prüfungen vor der Last, sonst löst schon der Start einen dritten Server aus");
});

const SKALIERUNG_AN = Object.freeze({ enabled: true, min: 2, max: 4, criteria: { cpu: { enabled: true, percentage: 60 }, memory: { enabled: false, percentage: 60 } } });
const VIER_SERVER_LAUFEN = Object.freeze({ skalierung: SKALIERUNG_AN, laufend: 4 });

for (const [name, { auftrag, start, ziel }] of Object.entries({
  "Normalmodus nach skalieren": { auftrag: AUFTRAG_NORMAL, start: SKALIEREN, ziel: NORMAL },
  "Normalmodus, bei Render ist schon ein Server eingetragen": { auftrag: AUFTRAG_NORMAL, start: NORMAL, ziel: NORMAL },
  "Lastmodus für kurz nach einem gescheiterten Zurückstellen": { auftrag: AUFTRAG_LAST, start: SKALIEREN, ziel: LAST },
  "Lastmodus für grenzen, bei Render sind schon zwei Server eingetragen": { auftrag: AUFTRAG_GRENZEN, start: SKALIEREN, ziel: GRENZEN },
  "Lastmodus für skalieren, bei Render sind schon zwei Server eingetragen": { auftrag: AUFTRAG_SKALIEREN, start: SKALIEREN, ziel: SKALIEREN },
})) {
  test(`${name}: läuft Staging noch mit automatischem Skalieren und vier Servern, ist es danach aus, und es laufen ${ziel.instanzen}`, async (t) => {
    const render = await starteRender(t, { start, automatik: VIER_SERVER_LAUFEN });
    const { fehler } = await stelleHer(render, auftrag);
    assert.equal(fehler, undefined);
    assert.equal(render.skalierung(), undefined, "das automatische Skalieren ist aus");
    assert.equal(render.laufendeServer(), ziel.instanzen);
    assert.deepEqual(render.stand(), ziel);
  });
}

test("Normalmodus: nennt Render das automatische Skalieren als ausgeschaltet, geht keine ändernde Anfrage an Render", async (t) => {
  const render = await starteRender(t, { automatik: { skalierung: { ...SKALIERUNG_AN, enabled: false } } });
  const { fehler } = await stelleHer(render, AUFTRAG_NORMAL);
  assert.equal(fehler, undefined);
  assert.deepEqual(render.aenderungen(), []);
});

test("Normalmodus: lässt sich das automatische Skalieren nicht abschalten, endet das Zurückstellen rot und nennt Schritt und HTTP-Status", async (t) => {
  const abschalten = `DELETE /services/${STAGING_DIENST}/autoscaling`;
  const render = await starteRender(t, { start: SKALIEREN, automatik: VIER_SERVER_LAUFEN, stoerung: (anfrage) => (anfrage === abschalten ? [HTTP_SERVERFEHLER, {}] : undefined) });
  const { fehler } = await stelleHer(render, AUFTRAG_NORMAL);
  assert.match(fehler?.message ?? "das Zurückstellen endete grün", /^Staging-Lastlauf abgebrochen: umstellen_gescheitert: .*Skalieren abschalten.*HTTP 500/);
});

for (const [von, start] of [["kurz", LAST], ["grenzen", GRENZEN]]) {
  test(`Normalmodus nach dem Lastmodus für ${von}: staging-echt ist wieder verknüpft, und am Dienst steht genau, was in render-staging.yaml steht`, async (t) => {
    const render = await starteRender(t, { start });
    const ausgabe = await stelltUm(render, AUFTRAG_NORMAL, NORMAL);
    assert.ok(ausgabe.includes("PRECALL_BRIEFING_MODEL"), `die Ausgabe nennt den entfernten Namen, war: ${ausgabe}`);
  });
}

test("Normalmodus: Starter hat auf Staging wieder die Minuten der Produktion, 20 für den verkauften Preis, 25 und 30 für frühere", async (t) => {
  const render = await starteRender(t, { start: LAST });
  const { fehler } = await stelleHer(render, AUFTRAG_NORMAL);
  assert.equal(fehler, undefined);
  assert.equal(render.stand().werte.MINUTEN_STARTER, "20,25,30");
});

test("Normalmodus: eine unbekannte ART in der Umgebung hält das Zurückstellen nicht auf", async (t) => {
  const render = await starteRender(t, { start: LAST });
  await stelltUm(render, { ...AUFTRAG_NORMAL, art: "grenzn" }, NORMAL);
});

test("Lastmodus für last direkt nach grenzen: die 3 Anrufe je Ziel und die zweite Instanz bleiben nicht zurück", async (t) => {
  const render = await starteRender(t, { start: GRENZEN });
  await stelltUm(render, { modus: "last", art: "last" }, LAST);
});

for (const [name, ziel, auftrag] of [
  ["Lastmodus für kurz", LAST, AUFTRAG_LAST],
  ["Lastmodus für grenzen", GRENZEN, AUFTRAG_GRENZEN],
  ["Normalmodus", NORMAL, AUFTRAG_NORMAL],
]) {
  test(`${name}: steht Staging schon so, geht keine ändernde Anfrage an Render`, async (t) => {
    const render = await starteRender(t, { start: ziel });
    await stelltUm(render, auftrag, ziel);
    assert.deepEqual(render.aenderungen(), []);
    assert.notEqual(render.anfragen.length, 0, "der Stand wurde bei Render gelesen");
  });
}

const mitWerten = (stand, werte) => ({ ...stand, werte: { ...stand.werte, ...werte } });
const ohneWert = (stand, name) => ({ ...stand, werte: Object.fromEntries(Object.entries(stand.werte).filter(([einer]) => einer !== name)) });

for (const [abweichung, { start, auftrag, ziel, aenderung }] of Object.entries({
  "MAX_CALLS_PER_HOUR steht falsch": { start: mitWerten(LAST, { MAX_CALLS_PER_HOUR: "6" }), auftrag: AUFTRAG_LAST, ziel: LAST, aenderung: `PUT ${WERT}/MAX_CALLS_PER_HOUR` },
  "LLM_MODEL fehlt am Dienst": { start: ohneWert(NORMAL, "LLM_MODEL"), auftrag: AUFTRAG_NORMAL, ziel: NORMAL, aenderung: `PUT ${WERT}/LLM_MODEL` },
  "DATABASE_URL nennt im Lastmodus noch die normale Datenbank": { start: mitWerten(LAST, { DATABASE_URL: NORMAL.werte.DATABASE_URL }), auftrag: AUFTRAG_LAST, ziel: LAST, aenderung: `PUT ${WERT}/DATABASE_URL` },
  "DATABASE_URL nennt im Normalmodus noch hermes_last": { start: mitWerten(NORMAL, { DATABASE_URL: LAST.werte.DATABASE_URL }), auftrag: AUFTRAG_NORMAL, ziel: NORMAL, aenderung: `PUT ${WERT}/DATABASE_URL` },
  "im Lastmodus steht noch die normale Aufbewahrung, mit der Hermes ältere Anrufe des Bestands löscht": { start: mitWerten(LAST, { RETENTION_DAYS: "30" }), auftrag: AUFTRAG_LAST, ziel: LAST, aenderung: `PUT ${WERT}/RETENTION_DAYS` },
  "im Normalmodus ist das Löschen alter Anrufe noch abgeschaltet": { start: mitWerten(NORMAL, { RETENTION_DAYS: "0" }), auftrag: AUFTRAG_NORMAL, ziel: NORMAL, aenderung: `PUT ${WERT}/RETENTION_DAYS` },
  "PRECALL_BRIEFING_MODEL steht im Normalmodus noch am Dienst": { start: mitWerten(NORMAL, { PRECALL_BRIEFING_MODEL: "claude-sonnet-5" }), auftrag: AUFTRAG_NORMAL, ziel: NORMAL, aenderung: `DELETE ${WERT}/PRECALL_BRIEFING_MODEL` },
  "die zweite Instanz läuft noch": { start: { ...NORMAL, instanzen: 2 }, auftrag: AUFTRAG_NORMAL, ziel: NORMAL, aenderung: `POST /services/${STAGING_DIENST}/scale` },
  "keine Gruppe ist verknüpft": { start: { ...NORMAL, gruppen: [] }, auftrag: AUFTRAG_NORMAL, ziel: NORMAL, aenderung: `POST /env-groups/evg-echt3/services/${STAGING_DIENST}` },
  "beide Gruppen sind verknüpft, verlangt ist der Normalmodus": { start: { ...NORMAL, gruppen: [GRUPPE_LAST, GRUPPE_ECHT] }, auftrag: AUFTRAG_NORMAL, ziel: NORMAL, aenderung: `DELETE /env-groups/evg-last2/services/${STAGING_DIENST}` },
  "beide Gruppen sind verknüpft, verlangt ist der Lastmodus": { start: { ...LAST, gruppen: [GRUPPE_LAST, GRUPPE_ECHT] }, auftrag: AUFTRAG_LAST, ziel: LAST, aenderung: `DELETE /env-groups/evg-echt3/services/${STAGING_DIENST}` },
})) {
  test(`Modus herstellen: ${abweichung}, dann ändert sich bei Render nur das`, async (t) => {
    const render = await starteRender(t, { start });
    const { fehler } = await stelleHer(render, auftrag);
    assert.equal(fehler, undefined);
    assert.deepEqual(render.aenderungen(), [aenderung]);
    assert.deepEqual(render.stand(), ziel);
  });
}

const FREMDE_INSTANZ = "dpg-andereinstanz9876543210-a";
const AUF_FREMDER_INSTANZ = adresseVonAussen("hermes_staging", `${FREMDE_INSTANZ}.frankfurt-postgres.render.com`);
const mitNormalerAdresse = (modus, adresse) => ({ ...zugaengeFuer(modus), STAGING_DATENBANK_URL: adresse });

test("Normalmodus: steht am Dienst schon eine andere Datenbank als hermes_last, bleibt DATABASE_URL, wie sie ist, auch wenn STAGING_DATENBANK_URL einen anderen Namen oder eine andere Instanz nennt", async (t) => {
  const start = mitWerten(NORMAL, { DATABASE_URL: adresseAmDienst("nach_der_wiederherstellung") });
  for (const adresse of [adresseVonAussen(), AUF_FREMDER_INSTANZ]) {
    const render = await starteRender(t, { start });
    const { fehler } = await stelleHer(render, { ...AUFTRAG_NORMAL, zugaenge: mitNormalerAdresse("normal", adresse) });
    assert.equal(fehler, undefined);
    assert.deepEqual(render.aenderungen(), []);
    assert.deepEqual(render.auftraege(), []);
  }
});

const VON_NORMAL_ZU_LAST = [AUFTRAG_LAST, NORMAL];
const VON_LAST_ZU_NORMAL = [AUFTRAG_NORMAL, LAST];
const SCHON_IM_LASTMODUS = [AUFTRAG_LAST, LAST];
const SCHON_IM_NORMALMODUS = [AUFTRAG_NORMAL, NORMAL];
const nichtBeiRender = (stand) => mitWerten(stand, { DATABASE_URL: stand.werte.DATABASE_URL.replace(/@[^:]+:/, "@datenbank-eins.example.invalid:") });

for (const [name, { wechsel, am = (stand) => stand, normaleAdresse = adresseVonAussen(), nennt = /STAGING_DATENBANK_URL/ }] of Object.entries({
  "DATABASE_URL fehlt am Dienst": { wechsel: [VON_NORMAL_ZU_LAST, SCHON_IM_NORMALMODUS], am: (stand) => ohneWert(stand, "DATABASE_URL"), nennt: /\bDATABASE_URL\b/ },
  "DATABASE_URL am Dienst ist keine lesbare Adresse": { wechsel: [VON_NORMAL_ZU_LAST, SCHON_IM_NORMALMODUS], am: (stand) => mitWerten(stand, { DATABASE_URL: "postgresql://rolle_erfunden:geheim@" }), nennt: /\bDATABASE_URL\b/ },
  "STAGING_DATENBANK_URL nennt selbst hermes_last": { wechsel: [VON_NORMAL_ZU_LAST, VON_LAST_ZU_NORMAL], normaleAdresse: adresseVonAussen("hermes_last") },
  "die beiden Adressen nennen verschiedene Datenbank-Instanzen": { wechsel: [VON_NORMAL_ZU_LAST, SCHON_IM_LASTMODUS, VON_LAST_ZU_NORMAL], normaleAdresse: AUF_FREMDER_INSTANZ },
  "keine der beiden Adressen nennt eine Instanz bei Render": { wechsel: [VON_NORMAL_ZU_LAST, VON_LAST_ZU_NORMAL], am: nichtBeiRender, normaleAdresse: adresseVonAussen("hermes_staging", "datenbank-zwei.example.invalid") },
})) {
  test(`Modus herstellen: ${name}, dann endet der Befehl mit Grund und ohne Adresse, und bei Render ändert sich nichts`, async (t) => {
    for (const [auftrag, stand] of wechsel) {
      const render = await starteRender(t, { start: am(stand) });
      const { fehler, ausgabe } = await stelleHer(render, { ...auftrag, zugaenge: mitNormalerAdresse(auftrag.modus, normaleAdresse) });
      pruefeAblehnung(render, fehler);
      assert.match(fehler.message, nennt);
      const gesagt = ausgabe + fehler.message;
      pruefeOhneWerte(gesagt);
      for (const rechner of [FREMDE_INSTANZ, "example.invalid"]) assert.ok(!gesagt.includes(rechner), `der Rechner der Datenbank steht in der Ausgabe: ${gesagt}`);
    }
  });
}

test("Modus herstellen: andere Dienste behalten ihre Verknüpfungen mit den Gruppen", async (t) => {
  const render = await starteRender(t);
  const vorher = render.fremdeVerknuepfungen();
  for (const auftrag of [AUFTRAG_LAST, AUFTRAG_GRENZEN, AUFTRAG_NORMAL]) assert.equal((await stelleHer(render, auftrag)).fehler, undefined);
  assert.equal(render.fremdeVerknuepfungen(), vorher);
  assert.deepEqual(render.stand(), NORMAL);
});

for (const [name, auftrag] of [
  ["ohne Modus", { modus: undefined, art: "kurz" }],
  ["unbekannter Modus", { modus: "lasst", art: "kurz" }],
  ["ein Modus, den jedes Objekt kennt", { modus: "constructor", art: "kurz" }],
  ["last ohne ART", { modus: "last" }],
  ["last mit leerer ART", { modus: "last", art: "" }],
  ["last mit der Art vergleich, die nur im Nachbau läuft", { modus: "last", art: "vergleich" }],
  ["last mit Tippfehler in der ART", { modus: "last", art: "grenzn" }],
  ["last mit einer ART, die jedes Objekt kennt", { modus: "last", art: "constructor" }],
]) {
  test(`Modus herstellen: ${name} wird abgelehnt, bevor eine Anfrage an Render geht`, async (t) => {
    const render = await starteRender(t);
    const { fehler } = await stelleHer(render, auftrag);
    pruefeAblehnung(render, fehler);
    assert.deepEqual(render.anfragen, []);
    assert.deepEqual(render.abgefragt, []);
  });
}

test("Modus-Befehl mit einem fremden Dienst als weiterem Argument: er endet rot mit einer Zeile, bevor eine Anfrage an Render geht", async (t) => {
  const render = await starteRender(t);
  pruefeAbbruch(render, await rufeAuf(render, ["last", "srv-fremd"], "kurz"));
  assert.deepEqual(render.anfragen, []);
  assert.deepEqual(render.abgefragt, []);
});

for (const [name, ziel] of Object.entries({
  "ein anderer Dienst": { dienst: "srv-fremderfunden9" },
  "eine andere Gruppe für den Normalmodus": { gruppen: { last: GRUPPE_LAST, normal: "hermes-live" } },
  "eine andere Gruppe für den Lastmodus": { gruppen: { last: "hermes-live", normal: GRUPPE_ECHT } },
  "vertauschte Gruppen": { gruppen: { last: GRUPPE_ECHT, normal: GRUPPE_LAST } },
})) {
  test(`Modus herstellen: ${name} wird abgelehnt, bevor eine Anfrage an Render geht`, async (t) => {
    for (const auftrag of [AUFTRAG_LAST, AUFTRAG_NORMAL]) {
      const render = await starteRender(t);
      const { fehler } = await stelleHer(render, { ...auftrag, ...ziel });
      pruefeAblehnung(render, fehler);
      assert.deepEqual(render.anfragen, []);
    }
  });
}

test("Modus herstellen: der Render-Schlüssel geht nie an eine fremde Adresse aus RENDER_API_URL", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const render = await starteRender(t);
  const { fehler } = await stelleHer({ ...render, adresse: "https://render.example.invalid/v1" }, AUFTRAG_LAST);
  pruefeAblehnung(render, fehler);
  assert.match(fehler.message, /RENDER_API_URL/);
  assert.equal(fetch.mock.callCount(), 0);
});

for (const [name, stoerung] of [
  ["HTTP 401", [HTTP_NICHT_ANGEMELDET, {}]],
  ["HTTP 429", [HTTP_ZU_VIELE, {}]],
  ["HTTP 500", [HTTP_SERVERFEHLER, {}]],
  [KEINE_ANTWORT, KEINE_ANTWORT],
  [OHNE_JSON, OHNE_JSON],
]) {
  test(`Modus herstellen: lässt sich irgendein Teil des Standes nicht lesen (${name}), wird bei Render nichts verändert`, async (t) => {
    for (const [auftrag, start] of [[AUFTRAG_LAST, NORMAL], [AUFTRAG_NORMAL, GRENZEN]]) {
      const heil = await starteRender(t, { start });
      assert.equal((await stelleHer(heil, auftrag)).fehler, undefined);
      for (const gestoert of heil.gelesen()) {
        const render = await starteRender(t, { start, stoerung: (anfrage) => (anfrage === gestoert ? stoerung : undefined) });
        const { fehler } = await stelleHer(render, auftrag);
        pruefeAblehnung(render, fehler);
      }
    }
  });
}

test("Modus-Befehl: gibt Render den Stand nicht heraus, endet er rot mit einer Zeile", async (t) => {
  const render = await starteRender(t, { stoerung: () => [HTTP_SERVERFEHLER, {}] });
  const lauf = await rufeAuf(render, ["last"], "kurz");
  pruefeAbbruch(render, lauf);
  assert.match(lauf.stderr, /HTTP 500/);
});

const ohneGruppe = (weg) => (alle) => alle.filter(({ name }) => name !== weg);
const doppelt = (name) => (alle) => [...alle, { id: "evg-doppelt5", name, dienste: new Set() }];

for (const [name, fall] of Object.entries({
  "die Kennung bei Render zu einem anderen Dienst gehört": { dienst: { serviceDetails: { url: "https://hermes-live.example.invalid" } } },
  "es staging-last nicht gibt, nur eine Gruppe mit ähnlichem Namen": { gruppen: ohneGruppe(GRUPPE_LAST) },
  "es staging-echt nicht gibt, nur eine Gruppe mit ähnlichem Namen": { gruppen: ohneGruppe(GRUPPE_ECHT) },
  "es staging-last zweimal gibt": { gruppen: doppelt(GRUPPE_LAST) },
  "es staging-echt zweimal gibt": { gruppen: doppelt(GRUPPE_ECHT) },
})) {
  test(`Modus herstellen: es wird nichts verändert, wenn ${name}`, async (t) => {
    for (const [auftrag, start] of [[AUFTRAG_LAST, NORMAL], [AUFTRAG_NORMAL, LAST]]) {
      const render = await starteRender(t, { start, ...fall });
      const { fehler } = await stelleHer(render, auftrag);
      pruefeAblehnung(render, fehler);
    }
  });
}

test("Auto-Deploy ist an: der Lastmodus wird nicht hergestellt, der Normalmodus schon", async (t) => {
  const dienst = { autoDeployTrigger: "commit" };
  const vorLast = await starteRender(t, { dienst });
  const { fehler } = await stelleHer(vorLast, AUFTRAG_LAST);
  pruefeAblehnung(vorLast, fehler);
  assert.match(fehler.message, /Auto-Deploy/);
  const nachLast = await starteRender(t, { dienst, start: LAST });
  await stelltUm(nachLast, AUFTRAG_NORMAL, NORMAL);
});

function schrittMuster(aenderung) {
  const [methode, pfad] = aenderung.split(" ");
  if (pfad.endsWith("/scale")) return [/Instanz/i];
  if (pfad.startsWith(WERT)) return [new RegExp(`\\b${pfad.slice(WERT.length + 1)}\\b`)];
  return [pfad.includes("evg-last2") ? /staging-last/ : /staging-echt/, methode === "POST" ? /verknüpfen/i : /lösen/i];
}

for (const [name, antwort, imText] of [
  ["mit HTTP 500", [HTTP_SERVERFEHLER, { message: `ungültig: ${WERTE_GRENZEN.LLM_MODEL} ${WERTE_LAST.RATE_LIMIT_PER_MIN}` }], /HTTP 500/],
  ["ohne Antwort", KEINE_ANTWORT, /keine Antwort/],
]) {
  test(`Modus herstellen: scheitert eine Änderung ${name}, folgt keine weitere, und die Meldung nennt den Schritt und keinen Wert`, async (t) => {
    for (const [auftrag, start] of [[AUFTRAG_GRENZEN, NORMAL], [AUFTRAG_NORMAL, GRENZEN]]) {
      const heil = await starteRender(t, { start });
      assert.equal((await stelleHer(heil, auftrag)).fehler, undefined);
      for (const gescheitert of heil.aenderungen()) {
        const render = await starteRender(t, { start, stoerung: (anfrage) => (anfrage === gescheitert ? antwort : undefined) });
        const { fehler, ausgabe } = await stelleHer(render, auftrag);
        assert.match(fehler?.message ?? "", /^Staging-Lastlauf abgebrochen: umstellen_gescheitert: /, `${gescheitert} scheitert`);
        for (const muster of [...schrittMuster(gescheitert), imText]) assert.match(fehler.message, muster);
        const versucht = render.aenderungen();
        assert.equal(versucht.indexOf(gescheitert), versucht.length - 1, `nach ${gescheitert} folgt keine Änderung, war: ${versucht.join(", ")}`);
        assert.deepEqual(render.auftraege(), [], "ein halb umgestellter Stand wird nicht ausgeliefert");
        pruefeNieBeideGruppen(render);
        pruefeOhneWerte(ausgabe + fehler.message);
      }
    }
  });
}
