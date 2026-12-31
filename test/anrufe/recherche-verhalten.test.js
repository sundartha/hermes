import { test, after } from "node:test";
import assert from "node:assert/strict";
import { makeConfigOverrides } from "../helpers.js";
import { EXA_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { schweigeBisZurFrist, starteNachbau } from "../gemeinsam/nachbau.js";

const EXA_KEY = EXA_SCHLUESSEL_BEISPIEL;
const HTTP_OK = 200;
const HTTP_SERVER_ERROR = 503;
const LANGE_FRIST_MS = 5000;

const SUCHE = Object.freeze({ methode: "POST", pfad: "/search" });

const nachbau = await starteNachbau({ after });
process.env.EXA_API_BASE = `${nachbau.url}/`;

const { config } = await import("../../src/config.ts");
const { withConfig, withConfigOverrides } = makeConfigOverrides(config);
const registry = await import("../../src/elevenlabs/research/registry.ts");
const { LOOKUP_MAX_FACTS, LOOKUP_QUERY_MAX_CHARS, lookupFactsFrom, sanitizeLookupQuery } =
  await import("../../src/elevenlabs/research/lookup-guard.ts");
const { RESEARCH_EGRESS_FIELDS, researchEgressInput } =
  await import("../../src/elevenlabs/research/sanitize.ts");

const LOOKUP_AN = { exaApiKey: EXA_KEY };
const aktiverAusruf = (extra = {}) => ({
  id: "call_recherche",
  tenantId: "t1",
  direction: "outbound",
  status: "active",
  ...extra,
});

test("Sucheingabe: fuenf Ziffern am Stueck sind gesperrt, vier bleiben erlaubt", () => {
  assert.equal(sanitizeLookupQuery("Nummer 12345 pruefen"), null);
  assert.equal(sanitizeLookupQuery("Nummer 1234 pruefen"), "Nummer 1234 pruefen");
});

test("Sucheingabe: jedes Trennzeichen ueber die ganze Ziffernfolge wird durchschaut", () => {
  for (const geschrieben of [
    "1-2-3-4-5-6",
    "1/2/3/4/5/6",
    "(1)(2)(3)(4)(5)",
    "1.2.3.4.5.6",
    "1 2 3 4 5 6",
    "12 34 56",
  ]) {
    assert.equal(sanitizeLookupQuery(`Wert ${geschrieben}`), null, geschrieben);
  }
});

test("Sucheingabe: E-Mail-Form wird nur mit Text auf beiden Seiten des @ erkannt", () => {
  assert.equal(sanitizeLookupQuery("a@b"), null);
  assert.equal(sanitizeLookupQuery("Kontakt x@y.de bitte"), null);
  assert.equal(sanitizeLookupQuery("foo@"), "foo@");
  assert.equal(sanitizeLookupQuery("@bar"), "@bar");
  assert.equal(sanitizeLookupQuery("foo @ bar"), "foo @ bar");
});

test("Sucheingabe: die Zielnummer wird auch als kurze Ziffernfolge und ohne Gespraech erkannt", () => {
  const call = { to: "+49 30" };
  assert.equal(sanitizeLookupQuery("Vorwahl 4930 Berlin", call), null);
  assert.equal(sanitizeLookupQuery("Vorwahl 49 30 Berlin", call), null);
  assert.equal(sanitizeLookupQuery("Vorwahl 4931 Berlin", call), "Vorwahl 4931 Berlin");
  assert.equal(sanitizeLookupQuery("Hallo Welt", {}), "Hallo Welt");
  assert.equal(sanitizeLookupQuery("Hallo Welt", { to: "" }), "Hallo Welt");
  assert.equal(sanitizeLookupQuery("Hallo Welt"), "Hallo Welt");
  assert.equal(sanitizeLookupQuery("Hallo Welt", null), "Hallo Welt");
});

const ANRUFER = "+491701111111";
const HERMES_NUMMER = "+491700000000";
const NUMMER_IN_STUECKEN = "Rueckruf an plus 49 dann 1701 dann 1111 dann 11";
const NUMMER_MIT_BUCHSTABEN = "Nummer 49a1701b1111c11 suchen";

test("Sucheingabe (#8549): die Nummer beider Leitungsenden geht nie hinaus, in jeder Richtung und auch zerstueckelt", () => {
  const faelle = [
    { lage: "eingehend, Anrufer in from, in Stuecken", call: { direction: "inbound", from: ANRUFER, to: HERMES_NUMMER }, query: NUMMER_IN_STUECKEN },
    { lage: "eingehend, Anrufer in from, mit Buchstaben", call: { direction: "inbound", from: ANRUFER, to: HERMES_NUMMER }, query: NUMMER_MIT_BUCHSTABEN },
    { lage: "eingehend, ohne Richtungsfeld", call: { from: ANRUFER, to: HERMES_NUMMER }, query: NUMMER_IN_STUECKEN },
    { lage: "ausgehend, Angerufener in to, in Stuecken", call: { direction: "outbound", from: HERMES_NUMMER, to: ANRUFER }, query: NUMMER_IN_STUECKEN },
    { lage: "ausgehend, Angerufener in to, mit Buchstaben", call: { direction: "outbound", from: HERMES_NUMMER, to: ANRUFER }, query: NUMMER_MIT_BUCHSTABEN },
  ];
  for (const { lage, call, query } of faelle) {
    assert.equal(sanitizeLookupQuery(query, call), null, lage);
  }
  assert.equal(
    sanitizeLookupQuery("Oeffnungszeiten Rathaus 1701", { direction: "inbound", from: ANRUFER, to: HERMES_NUMMER }),
    "Oeffnungszeiten Rathaus 1701",
    "eine Sachfrage ohne die Nummer geht weiter hinaus",
  );
});

test("Sucheingabe: Leerraum wird zusammengezogen und die Laenge bleibt hoechstens 120", () => {
  assert.equal(LOOKUP_QUERY_MAX_CHARS, 120);
  assert.equal(sanitizeLookupQuery("  Zwei   Woerter\n\tmehr  "), "Zwei Woerter mehr");
  const genau = "a".repeat(LOOKUP_QUERY_MAX_CHARS);
  assert.equal(sanitizeLookupQuery(genau), genau);
  const drueber = `${"b".repeat(LOOKUP_QUERY_MAX_CHARS - 1)} cd`;
  assert.equal(sanitizeLookupQuery(drueber), "b".repeat(LOOKUP_QUERY_MAX_CHARS - 1));
  const mitWorten = `${"wort ".repeat(30)}ende`;
  const gekappt = sanitizeLookupQuery(mitWorten);
  assert.equal(gekappt, "wort ".repeat(24).trim());
});

test("Sucheingabe: eine woertliche Anrufer-Wortfolge ohne Anrufer-Zeile wird nicht verworfen", () => {
  const call = { transcript: [{ role: "agent", text: "eins zwei drei vier fuenf sechs" }] };
  assert.equal(
    sanitizeLookupQuery("eins zwei drei vier fuenf sechs", call),
    "eins zwei drei vier fuenf sechs",
  );
});

test("Fakten: Menge, Reihenfolge und Laenge", () => {
  assert.equal(LOOKUP_MAX_FACTS, 3);
  assert.deepEqual(lookupFactsFrom(["", "a", "  ", "b", 7, "c", "d"]), ["a", "b", "c"]);
  assert.deepEqual(lookupFactsFrom(["x\u0007y", "p​q", "m\r\n\tn"]), ["x y", "p q", "m n"]);
  const lang = lookupFactsFrom([`${"wort ".repeat(60)}ende`]);
    assert.equal(lang[0], "wort ".repeat(40).trim());
  assert.equal(lookupFactsFrom(["a".repeat(200)])[0].length, 200);
  assert.deepEqual(lookupFactsFrom(["a", "b"]), ["a", "b"]);
  assert.deepEqual(lookupFactsFrom([]), []);
});

test("Weitergabe an die Vorab-Recherche: nur Ziel, Notizen und Auflagen, nur wenn vorhanden", () => {
  assert.deepEqual(RESEARCH_EGRESS_FIELDS, ["objective", "ownerNotes", "constraints"]);
  assert.deepEqual(
    researchEgressInput({
      objective: "Termin",
      ownerNotes: "",
      constraints: 0,
      to: "+4915112345678",
      transcript: ["geheim"],
    }),
    { objective: "Termin", ownerNotes: "", constraints: 0 },
  );
  assert.deepEqual(researchEgressInput({ objective: null, ownerNotes: undefined }), {});
  assert.deepEqual(researchEgressInput(undefined), {});
  assert.deepEqual(researchEgressInput(null), {});
  assert.deepEqual(researchEgressInput({ constraints: false }), { constraints: false });
});

const vorabRecherche = ({ schalter, mandantenrecht }) =>
  withConfig("researchEnabled", schalter, () => registry.precallResearchProvider({ tenantAllows: mandantenrecht }));

test("Vorab-Recherche: es gibt sie nur, wenn der Betreiber sie einschaltet und der Kunde sie erlaubt", async () => {
  assert.notEqual(await vorabRecherche({ schalter: true, mandantenrecht: true }), null);
  assert.equal(await vorabRecherche({ schalter: true, mandantenrecht: false }), null);
  assert.equal(await vorabRecherche({ schalter: false, mandantenrecht: true }), null);
});

test("Vorab-Recherche: das Modell bekommt die Websuche mit hoechstens einer Suche", async () => {
  const recherche = await vorabRecherche({ schalter: true, mandantenrecht: true });
  assert.deepEqual(recherche.researchTools(), [{ type: "web_search_20250305", name: "web_search", max_uses: 1 }]);
});

test("Vorab-Recherche: fuer die Kosten zaehlt die gemeldete Zahl der Suchen, ohne Meldung ist sie unbekannt", async () => {
  const recherche = await vorabRecherche({ schalter: true, mandantenrecht: true });
  const gemeldet = (anzahl) => ({ usage: { server_tool_use: { web_search_requests: anzahl } } });
  assert.equal(recherche.searchCount(gemeldet(3)), 3);
  assert.equal(recherche.searchCount(gemeldet(0)), 0);
  assert.equal(recherche.searchCount({ usage: {} }), null);
  assert.equal(recherche.searchCount({}), null);
  assert.equal(recherche.searchCount(undefined), null);
});

test("Suche im Gespraech: nur der Schluessel entscheidet, ohne Mandantenrecht", () => {
  withConfigOverrides(LOOKUP_AN, () => {
    assert.equal(typeof registry.inCallSearchProvider().searchFacts, "function");
  });
  withConfigOverrides({ ...LOOKUP_AN, exaApiKey: "" }, () => {
    assert.equal(registry.inCallSearchProvider(), null);
  });
});

test("ElevenLabs-Suche (#8549): fuer jeden aktiven Anruf, ausgehend wie eingehend, ohne Profil zu lesen", async () => {
  await withConfigOverrides(LOOKUP_AN, async () => {
    assert.notEqual(await registry.elevenLabsLookupProviderFor(aktiverAusruf()), null);
    assert.notEqual(await registry.elevenLabsLookupProviderFor(aktiverAusruf({ tenantId: "t_ohne_profil" })), null);
    assert.notEqual(await registry.elevenLabsLookupProviderFor(aktiverAusruf({ direction: "inbound" })), null, "auch im eingehenden Anruf");
    assert.equal(await registry.elevenLabsLookupAvailableFor(aktiverAusruf({ direction: "inbound" })), true, "auch im eingehenden Anruf");
    assert.equal(await registry.elevenLabsLookupProviderFor(aktiverAusruf({ status: "completed" })), null);
    assert.equal(await registry.elevenLabsLookupProviderFor(undefined), null);
  });
});

test("ElevenLabs-Suche: keine Hoechstzahl je Anruf, die Zahl bisheriger Suchen aendert nichts", async () => {
  await withConfigOverrides(LOOKUP_AN, async () => {
    const mitLog = (n) => aktiverAusruf({ lookupLog: new Array(n).fill({}) });
    for (const n of [0, 1, 2, 3, 4, 50]) {
      assert.equal(await registry.elevenLabsLookupAvailableFor(mitLog(n)), true, `${n} bisherige Suchen`);
    }
  });
});

const exaSuche = (query, timeoutMs = LANGE_FRIST_MS) =>
  withConfigOverrides(LOOKUP_AN, () =>
    registry.inCallSearchProvider().searchFacts({ query, timeoutMs }),
  );

test("Exa: die Anfrage geht als POST mit Schluessel und Suchauftrag an /search", async () => {
  const vorher = await nachbau.anfragen(SUCHE);
  await exaSuche("Oeffnungszeiten Baumarkt");
  const neue = (await nachbau.anfragen(SUCHE)).slice(vorher.length);
  assert.equal(neue.length, 1);
  const [{ abfrage, kopf, inhalt }] = neue;
  assert.equal(abfrage, "");
  assert.equal(kopf["x-api-key"], EXA_KEY);
  assert.equal(kopf["content-type"], "application/json");
  assert.equal(kopf.accept, "application/json");
  assert.deepEqual(JSON.parse(inhalt), {
    query: "Oeffnungszeiten Baumarkt",
    type: "auto",
    numResults: LOOKUP_MAX_FACTS,
    contents: { highlights: true },
  });
});

test("Exa: Fakten aus Titel und erstem Treffertext, Leeres faellt weg", async () => {
  await nachbau.bestelle({
    ...SUCHE,
    status: HTTP_OK,
    inhalt: JSON.stringify({
      results: [
        { title: "Titel A", highlights: ["Text A", "Text A2"] },
        { title: "Nur Titel" },
        { highlights: ["Nur Text"] },
        { title: "", highlights: [] },
        null,
        {},
      ],
    }),
  });
  assert.deepEqual(await exaSuche("x"), {
    ok: true,
    facts: ["Titel A: Text A", "Nur Titel", "Nur Text"],
    kostenUsd: null,
  });
  await nachbau.bestelle({ ...SUCHE, status: HTTP_OK, inhalt: "{}" });
  assert.deepEqual(await exaSuche("x"), { ok: true, facts: [], kostenUsd: null });
  await nachbau.bestelle({ ...SUCHE, status: HTTP_OK, inhalt: "null" });
  assert.deepEqual(await exaSuche("x"), { ok: true, facts: [], kostenUsd: null });
});

test("Exa: der Betrag aus costDollars.total kommt mit den Fakten zurueck, ein unbrauchbarer Betrag als null", async () => {
  const mitBetrag = (costDollars) => ({
    ...SUCHE,
    status: HTTP_OK,
    inhalt: JSON.stringify({ results: [{ title: "Titel A", highlights: ["Text A"] }], costDollars }),
  });
  for (const [costDollars, kostenUsd] of [
    [{ total: 0.008 }, 0.008],
    [{ total: 0 }, 0],
    [{ total: -0.01 }, null],
    [{ total: "0.01" }, null],
    [{ total: null }, null],
    [{}, null],
  ]) {
    await nachbau.bestelle(mitBetrag(costDollars));
    assert.deepEqual(
      await exaSuche("x"),
      { ok: true, facts: ["Titel A: Text A"], kostenUsd },
      `costDollars ${JSON.stringify(costDollars)}`,
    );
  }
});

test("Exa: Fehler werden als Grund gemeldet statt geworfen", async (t) => {
  await nachbau.bestelle({ ...SUCHE, status: HTTP_SERVER_ERROR, inhalt: "{}" });
  assert.deepEqual(await exaSuche("x"), { ok: false, reason: "http_503" });
  await nachbau.bestelle({ ...SUCHE, status: HTTP_OK, inhalt: "kein json" });
  assert.deepEqual(await exaSuche("x"), { ok: false, reason: "error" });
  const nachSchweigen = await schweigeBisZurFrist(t, nachbau, { weg: SUCHE, fristMs: LANGE_FRIST_MS, anfrage: () => exaSuche("x", LANGE_FRIST_MS) });
  assert.deepEqual(nachSchweigen, { ok: false, reason: "timeout" });
});

test("Sucheingabe: eine Anrufer-Zeile ohne Text wird uebersprungen, die uebrigen zaehlen weiter", () => {
  const frage = "eins zwei drei vier fuenf sechs";
  assert.equal(
    sanitizeLookupQuery(frage, { transcript: [{ role: "caller", text: null }] }),
    frage,
  );
  assert.equal(
    sanitizeLookupQuery(frage, {
      transcript: [{ role: "caller" }, { role: "caller", text: frage }],
    }),
    null,
  );
});

test("Sucheingabe: leere Eintraege im Transkript werden uebersprungen, die uebrigen zaehlen weiter", () => {
  const frage = "eins zwei drei vier fuenf sechs";
  assert.equal(
    sanitizeLookupQuery(frage, { transcript: [null, undefined, { role: "caller", text: frage }] }),
    null,
  );
  assert.equal(sanitizeLookupQuery(frage, { transcript: [null] }), frage);
});
