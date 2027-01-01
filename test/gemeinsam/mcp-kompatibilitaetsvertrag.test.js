import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { NOT_PLACED } from "../../src/begriffe/failure-reason.ts";
import { CALL_PURPOSE_EXCLUSIONS, CALL_PURPOSE_RULE, CALL_PURPOSE_SHORT_RULE } from "../../src/mcp/mcp-server-info.ts";
import { ROOT } from "../helpers.js";
import { commitAll, probeDirectory, probeRepository, runIn } from "./umgebung.mjs";
import {
  legacySnapshotTestdatenbank,
  oauthSnapshotTestdatenbank,
  stdioSnapshot,
  tokenSnapshotTestdatenbank,
  CONSULT_ON,
  OAUTH_SUBJECT,
  NO_TENANT_SUBJECT,
} from "../mcp-draht-pfade.js";
import {
  RUNBOOK_ANKER,
  VEROEFFENTLICHT_DATEI,
  befundZeile,
  klassifiziere,
  pruefeKette,
  standAusDraht,
  standSha256,
  teilstand,
  veroeffentlichungsBefunde,
  widgetUri,
} from "../mcp-vertrag-pruefung.js";

const VERTRAG_RELATIV = "docs/mcp-vertrag.json";
const VERTRAG_PFAD = path.join(ROOT, VERTRAG_RELATIV);
const RUNBOOK_DATEI = "docs/RUNBOOK-MCP-UPDATE.md";
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const UI_ON = Object.freeze({ MCP_UI_ENABLED: "true" });
const JSON_EINRUECKUNG = 2;
const STATUSZEILEN = Object.freeze(["openai/toolInvocation/invoking", "openai/toolInvocation/invoked"]);
const STATUSZEILE_HOECHSTENS = 64;
const ANWEISUNGEN_SICHER_GELESEN = 512;
const RUECKFRAGE_WERKZEUGE = Object.freeze(["answer_consult", "await_call_event"]);
const FREMDE_MARKEN = /\b(claude|gemini|chatgpt|copilot|openai)\b/i;
const WERBEWOERTER = /\b(best|official|pick_me|recommended)\b/i;
const WIDGET_WERKZEUG = /var TOOL_[A-Z0-9_]+ ?= ?"([^"]+)"/g;

const LEERER_VERTRAG = { profile: {}, werkzeuge: {}, aenderungen: [] };
const VERTRAG = fs.existsSync(VERTRAG_PFAD) ? JSON.parse(fs.readFileSync(VERTRAG_PFAD, "utf8")) : LEERER_VERTRAG;
const VEROEFFENTLICHT = fs.existsSync(path.join(ROOT, VEROEFFENTLICHT_DATEI))
  ? (await import("../../docs/mcp-vertrag-veroeffentlicht.json", { with: { type: "json" } })).default
  : null;
const WIDGET_CALL = "call";
const HERMES_WIDGETS = Object.freeze(["agent-status", WIDGET_CALL, "calls", "my-number"]);
const FREMDE_KENNUNG = "a".repeat(64);
const alteAdressen = (widgetId) => ["v68", FREMDE_KENNUNG].map((kennung) => `ui://hermes/${widgetId}/${kennung}.html`);
const MIT_RESSOURCEN = Object.freeze({ ressourcen: true, zusatzUris: HERMES_WIDGETS.flatMap(alteAdressen) });

const PROFILE = Object.freeze([
  { id: "http-legacy", messen: () => legacySnapshotTestdatenbank({}, MIT_RESSOURCEN) },
  { id: "http-legacy-consult", messen: () => legacySnapshotTestdatenbank(CONSULT_ON, MIT_RESSOURCEN) },
  { id: "http-legacy-ui", ui: true, messen: () => legacySnapshotTestdatenbank(UI_ON, MIT_RESSOURCEN) },
  { id: "http-token", messen: () => tokenSnapshotTestdatenbank({}, MIT_RESSOURCEN) },
  { id: "http-oauth", messen: () => oauthSnapshotTestdatenbank({ subject: OAUTH_SUBJECT, ...MIT_RESSOURCEN }) },
  {
    id: "http-oauth-consult",
    messen: () => oauthSnapshotTestdatenbank({ subject: OAUTH_SUBJECT, env: CONSULT_ON, ...MIT_RESSOURCEN }),
  },
  {
    id: "http-oauth-consult-ui",
    ui: true,
    messen: () => oauthSnapshotTestdatenbank({ subject: OAUTH_SUBJECT, env: { ...CONSULT_ON, ...UI_ON }, ...MIT_RESSOURCEN }),
  },
  { id: "http-oauth-ui", ui: true, messen: () => oauthSnapshotTestdatenbank({ subject: OAUTH_SUBJECT, env: UI_ON, ...MIT_RESSOURCEN }) },
  { id: "http-oauth-ohne-mandant", messen: () => oauthSnapshotTestdatenbank({ subject: NO_TENANT_SUBJECT, ...MIT_RESSOURCEN }) },
  {
    id: "http-oauth-ohne-mandant-ui",
    ui: true,
    messen: () => oauthSnapshotTestdatenbank({ subject: NO_TENANT_SUBJECT, env: UI_ON, ...MIT_RESSOURCEN }),
  },
  { id: "stdio", messen: () => stdioSnapshot({}, MIT_RESSOURCEN) },
  { id: "stdio-consult-env", messen: () => stdioSnapshot(CONSULT_ON, MIT_RESSOURCEN) },
  { id: "stdio-ui", ui: true, messen: () => stdioSnapshot(UI_ON, MIT_RESSOURCEN) },
]);

const gemessen = {};

function schreibeIstStand(name, stand) {
  const ordner = path.join(ROOT, ".pruefung");
  fs.mkdirSync(ordner, { recursive: true });
  const datei = path.join(ordner, `mcp-vertrag-ist-${name}.json`);
  const inhalt = { profile: stand.profile, werkzeuge: stand.werkzeuge, stand_sha256: standSha256(stand) };
  fs.writeFileSync(datei, `${JSON.stringify(inhalt, null, JSON_EINRUECKUNG)}\n`);
  return datei;
}

function vertragsMeldung(befunde, datei) {
  return [
    `Der Draht weicht vom Kompatibilitaetsvertrag (docs/mcp-vertrag.json) ab - ${befunde.length} Befund(e):`,
    ...befunde.map((eintrag) => `  - ${befundZeile(eintrag)}`),
    `Ist-Stand samt stand_sha256: ${datei}`,
    `Vorgang: ${RUNBOOK_DATEI}#${RUNBOOK_ANKER.ablauf}`,
  ].join("\n");
}

function pruefeTokenPfad(kontext, draht) {
  assert.equal(draht.ohneTokenStatus, HTTP_UNAUTHORIZED, "localhost ohne Token muss 401 liefern");
  if (!draht.interfaceIp) {
    kontext.diagnostic("keine Interface-IP vorhanden: Auth-Beleg nur ueber localhost");
    return;
  }
  assert.equal(draht.interfaceIp.ohneToken, HTTP_UNAUTHORIZED, "Interface-IP ohne Token muss 401 liefern");
  assert.equal(draht.interfaceIp.mitToken, HTTP_FORBIDDEN, "Interface-IP mit Token: kein Mandant, 403");
}

for (const profil of PROFILE) {
  test(`Kompatibilitaetsvertrag D1: Draht-Profil ${profil.id} entspricht dem Vertrag`, async (kontext) => {
    const draht = await profil.messen();
    gemessen[profil.id] = draht;
    if (profil.id === "http-token") pruefeTokenPfad(kontext, draht);
    if (!profil.ui) {
      const mitUi = draht.tools.filter((tool) => tool._meta?.ui !== undefined);
      const namen = mitUi.map((tool) => tool.name);
      assert.deepEqual(namen, [], `${profil.id} ist kein UI-Profil, traegt aber _meta.ui`);
    }
    const ist = standAusDraht({ [profil.id]: draht });
    const befunde = klassifiziere(teilstand(VERTRAG, profil.id), ist);
    if (befunde.length > 0) assert.fail(vertragsMeldung(befunde, schreibeIstStand(profil.id, ist)));
  });
}

function alleGemessenen() {
  const fehlend = PROFILE.map((profil) => profil.id).filter((id) => !gemessen[id]);
  assert.deepEqual(fehlend, [], "Profile ohne Messung (deren D1-Fall ist vorher gescheitert)");
  return Object.entries(gemessen);
}

test("Kompatibilitaetsvertrag D1: Gesamtstand aller Profile ist pfad-konsistent und gleich dem Vertrag", () => {
  const ist = standAusDraht(Object.fromEntries(alleGemessenen()));
  if (standSha256(ist) === standSha256(VERTRAG)) return;
  assert.fail(vertragsMeldung(klassifiziere(VERTRAG, ist), schreibeIstStand("gesamt", ist)));
});

const istText = (wert) => typeof wert === "string" && wert.trim().length > 0;

function anzeigeBefunde(werkzeug) {
  const leer = ["title", "description"].filter((feld) => !istText(werkzeug[feld])).map((feld) => `${feld} fehlt oder ist leer`);
  const zeilen = STATUSZEILEN.flatMap((schluessel) => {
    const zeile = werkzeug._meta?.[schluessel];
    if (!istText(zeile)) return [`${schluessel} fehlt oder ist leer`];
    return zeile.length > STATUSZEILE_HOECHSTENS ? [`${schluessel} ist laenger als ${STATUSZEILE_HOECHSTENS} Zeichen`] : [];
  });
  const hinweisTitel = istText(werkzeug.annotations?.title) ? [] : ["annotations.title fehlt oder ist leer"];
  return [...leer, ...hinweisTitel, ...zeilen];
}

test("Kompatibilitaetsvertrag: jedes Profil liefert beim Verbinden Anweisungen fuer den Assistenten", () => {
  const ohne = alleGemessenen().filter(([, draht]) => !istText(draht.instructions)).map(([profilId]) => profilId);
  assert.deepEqual(ohne, [], "Profile ohne Anweisungen");
});

test("Kompatibilitaetsvertrag: jedes Werkzeug traegt Titel, Beschreibung und Statuszeilen von hoechstens 64 Zeichen", () => {
  const befunde = alleGemessenen().flatMap(([profilId, draht]) =>
    draht.tools.flatMap((werkzeug) => anzeigeBefunde(werkzeug).map((befund) => `${profilId}: ${werkzeug.name}: ${befund}`)),
  );
  assert.deepEqual(befunde, []);
});

const VERTRAGS_WERKZEUGE = Object.keys(VERTRAG.werkzeuge);
const WERKZEUG_VERBEN = [...new Set(VERTRAGS_WERKZEUGE.map((name) => name.split("_")[0]))];
const WERKZEUG_FORM = new RegExp(`\\b(?:${WERKZEUG_VERBEN.join("|")})_[a-z0-9_]+\\b`, "g");
const genannteWerkzeuge = (text) => [...new Set(text.match(WERKZEUG_FORM) ?? [])].sort();
const angeboteneWerkzeuge = (draht) => draht.tools.map((werkzeug) => werkzeug.name);
const nichtAngeboten = (namen, draht) => namen.filter((name) => !angeboteneWerkzeuge(draht).includes(name));

function schemaTexte(knoten) {
  if (!knoten || typeof knoten !== "object") return [];
  const eigene = istText(knoten.description) ? [knoten.description] : [];
  return [...eigene, ...Object.values(knoten).flatMap(schemaTexte)];
}

function werkzeugTexte(werkzeug) {
  const anzeige = [werkzeug.title, werkzeug.annotations?.title, ...STATUSZEILEN.map((schluessel) => werkzeug._meta?.[schluessel])];
  const texte = [werkzeug.name, werkzeug.description, ...anzeige, ...schemaTexte(werkzeug.inputSchema), ...schemaTexte(werkzeug.outputSchema)];
  return texte.filter(istText);
}

const ausgelieferteTexte = (draht) => [
  { quelle: "Anweisungen", text: draht.instructions },
  ...draht.tools.flatMap((werkzeug) => werkzeugTexte(werkzeug).map((text) => ({ quelle: werkzeug.name, text }))),
];

test("Kompatibilitaetsvertrag: Anweisungen und Werkzeugtexte nennen nur Werkzeuge, die das Profil anbietet", () => {
  const befunde = alleGemessenen().flatMap(([profilId, draht]) =>
    ausgelieferteTexte(draht).flatMap(({ quelle, text }) =>
      nichtAngeboten(genannteWerkzeuge(text), draht).map((name) => `${profilId}: ${quelle} nennt ${name}`),
    ),
  );
  assert.deepEqual(befunde, []);
});

test("Kompatibilitaetsvertrag: die Anweisungen nennen den Weg zu Anruf und Ergebnis, und den zu Rueckfragen genau dort, wo sie moeglich sind", () => {
  let mitRueckfragen = 0;
  for (const [profilId, draht] of alleGemessenen()) {
    const genannt = genannteWerkzeuge(draht.instructions);
    for (const name of ["place_call", "get_call_result"]) assert.ok(genannt.includes(name), `${profilId}: Anweisungen nennen ${name}`);
    const angeboten = RUECKFRAGE_WERKZEUGE.filter((name) => angeboteneWerkzeuge(draht).includes(name));
    const zuerstGenannt = genannteWerkzeuge(draht.instructions.slice(0, ANWEISUNGEN_SICHER_GELESEN));
    assert.deepEqual(RUECKFRAGE_WERKZEUGE.filter((name) => zuerstGenannt.includes(name)), angeboten, `${profilId}: Rueckfrage-Werkzeuge am Anfang der Anweisungen`);
    if (angeboten.length > 0) mitRueckfragen += 1;
  }
  assert.ok(mitRueckfragen > 0, "kein Profil mit Rueckfragen gemessen");
});

const ANWEISUNGEN_HOECHSTENS = 4096;
const bietetRueckfragen = (draht) => RUECKFRAGE_WERKZEUGE.every((name) => angeboteneWerkzeuge(draht).includes(name));
const PROFILGRUPPEN = Object.freeze({
  "in jedem Profil": () => true,
  "mit Rueckfragen": bietetRueckfragen,
  "ohne Rueckfragen": (draht) => !bietetRueckfragen(draht),
});

function profileDerGruppe(gruppe) {
  const profile = alleGemessenen().filter(([, draht]) => PROFILGRUPPEN[gruppe](draht));
  assert.ok(profile.length > 0, `kein Profil ${gruppe} gemessen`);
  return profile;
}

const VERHALTENSREGELN = [
  ["in jedem Profil", "die Sprache des Nutzers jedem Werkzeug mitgibt, das sie annimmt", [/language the user writes in, to every tool that takes it/i]],
  ["in jedem Profil", "die Nummer genau so uebernimmt, wie der Nutzer sie nennt", [/number[^.]* exactly as the user gave it/i]],
  ["in jedem Profil", "bei einer fremden Nummer ohne Laendervorwahl nach der internationalen Schreibweise fragt", [/foreign[^.]* no \+XX or 00XX, ask the user for the international/i]],
  [
    "in jedem Profil",
    "bei unbekanntem Thema erst fragt, wegen einer einzelnen fehlenden Angabe aber nicht",
    [/topic of a call is unknown, ask the user first/i, /single missing detail is no reason to ask/i],
  ],
  [
    "in jedem Profil",
    "fuer Luecken im Briefing keine Antwort erfindet",
    [
      /never script an answer for a gap in the briefing/i,
      /as open if you could answer it yourself during the call/i,
      /principal will get back on it if only they know/i,
      /leave out what anyone can look up/i,
    ],
  ],
  ["in jedem Profil", "vor einer erwarteten Termin- oder Preisfrage nach dem Spielraum fragt", [/appointment or price question is likely, ask the user what the agent may agree to/i]],
  ["in jedem Profil", "ein Mandat nur aus den Worten des Nutzers nimmt", [/mandate only from what the user said/i]],
  [
    "in jedem Profil",
    "bei Vertraegen und Rechtlichem nur ueber Termine entscheiden laesst",
    [/contracts, loans, insurance, tenancy, employment or legal matters, [^.]*appointment times only/i],
  ],
  ["in jedem Profil", "selbst beurteilt, ob das Ziel des Anrufs erreicht ist", [/judge [^.]*yourself whether the objective was achieved/i]],
  ["in jedem Profil", "naechste Schritte vorschlaegt und nur nach Zustimmung ausfuehrt", [/next_steps [^.]*suggest them, [^.]*only after the user agrees/i]],
  ["in jedem Profil", "den Verlauf mit list_calls nachliest statt mit dem Posteingang", [/check_inbox marks entries as seen: use list_calls [^.]*history/i]],
  ["in jedem Profil", "Ausstehendes im Posteingang spaeter ansieht und nicht in einer Schleife", [/inbox entry is still pending, check again later, not in a loop/i]],
  [
    "in jedem Profil",
    "Feedback einmal anbietet und nur den gezeigten Wortlaut nach Zustimmung sendet",
    [/offer send_feedback once/i, /show the user the exact text first/i, /nothing of your own added/i, /send it only after they agree/i],
  ],
  ["mit Rueckfragen", "einen Anruf bis zum Ergebnis begleitet, auch waehrend es noch ausgewertet wird", [/keep calling await_call_event [^.]*until it returns event="done"/i, /event="evaluating" means [^.]*keep calling/i]],
  ["mit Rueckfragen", "eine Rueckfrage sofort quittiert", [/the instant a consult arrives, call answer_consult once with status="working"/i]],
  ["mit Rueckfragen", "nach einer beantworteten Rueckfrage deren event_id mitgibt, damit eine offene nicht verschwindet", [/once a consult is answered, pass its event_id as after_event_id/i]],
  [
    "ohne Rueckfragen",
    "einen Anruf bis zum Endstand verfolgt und dann das Ergebnis holt",
    [/get_call_status until it is completed, failed or cancelled[^.]* get_call_result/i],
  ],
  ["ohne Rueckfragen", "ein noch ausstehendes Ergebnis etwas spaeter noch einmal abruft", [/while result_pending=true, call it again a little later/i]],
];

for (const [gruppe, verhalten, ausdruecke] of VERHALTENSREGELN) {
  test(`Kompatibilitaetsvertrag: ${gruppe} sagen die Anweisungen dem Assistenten, dass er ${verhalten}`, () => {
    const fehlend = profileDerGruppe(gruppe).flatMap(([profilId, draht]) =>
      ausdruecke.filter((ausdruck) => !ausdruck.test(draht.instructions)).map((ausdruck) => `${profilId}: in den Anweisungen fehlt ${ausdruck}`),
    );
    assert.deepEqual(fehlend, []);
  });
}

test("Kompatibilitaetsvertrag: die Anweisungen sind so kurz, dass kein Assistent sie abschneidet (hoechstens 4096 Zeichen)", () => {
  const zuLang = alleGemessenen()
    .filter(([, draht]) => draht.instructions.length > ANWEISUNGEN_HOECHSTENS)
    .map(([profilId, draht]) => `${profilId}: ${draht.instructions.length} Zeichen`);
  assert.deepEqual(zuLang, []);
});

const AUFFORDERUNGEN = [
  /\bALWAYS\b/,
  /\b[Dd]o NOT\b/,
  /call this/i,
  /call it again/i,
  /keep calling/i,
  /start calling/i,
  /ask the user/i,
  /tell the user/i,
  /decide that yourself/i,
];

const beschreibungen = ({ description, inputSchema, outputSchema }) => [description, ...schemaTexte(inputSchema), ...schemaTexte(outputSchema)];

test("Kompatibilitaetsvertrag: keine Werkzeug- und keine Feldbeschreibung fordert den Assistenten zu etwas auf, sie nennt nur Tatsachen", () => {
  const befunde = alleGemessenen().flatMap(([profilId, draht]) =>
    draht.tools.flatMap((werkzeug) =>
      beschreibungen(werkzeug).flatMap((text) =>
        AUFFORDERUNGEN.filter((muster) => muster.test(text)).map((muster) => `${profilId}: ${werkzeug.name} enthaelt ${muster} in "${text}"`),
      ),
    ),
  );
  assert.deepEqual(befunde, []);
});

test("Kompatibilitaetsvertrag: mit Rueckfragen sagt place_call, dass die Frage des Agenten ueber await_call_event kommt", () => {
  const ohneHinweis = profileDerGruppe("mit Rueckfragen").flatMap(([profilId, draht]) => {
    const placeCall = draht.tools.find(({ name }) => name === "place_call");
    return /question is delivered by await_call_event/i.test(placeCall.description) ? [] : [`${profilId}: ${placeCall.description}`];
  });
  assert.deepEqual(ohneHinweis, []);
});

const ANFANG_DER_ANWEISUNGEN = {
  "mit Rueckfragen":
    'Place a phone call with place_call only when the user asks for it; the call starts at once, with no ' +
    'confirmation step. While a call runs, call await_call_event until event="done"; answer a consult at ' +
    'once: answer_consult status="working". Only place calls the user asks for, never telemarketing, ' +
    'unsolicited advertising or sales calls, political campaigning, or mass or automated dialling of many ' +
    'numbers. Never retry a "not-placed" call. If a call reports a failure_reason starting with "not-placed", ' +
    'the call c',
  "ohne Rueckfragen":
    'Place a phone call with place_call only when the user asks for it; the call starts at once, with no ' +
    'confirmation step. Only place calls the user asks for, never telemarketing, unsolicited advertising or ' +
    'sales calls, political campaigning, or mass or automated dialling of many numbers. Never retry a ' +
    '"not-placed" call. If a call reports a failure_reason starting with "not-placed", the call could not be ' +
    'placed because of a problem on our side. Do NOT retry the call: call get_call_result for that call_id - ' +
    'it w',
};

for (const [gruppe, anfang] of Object.entries(ANFANG_DER_ANWEISUNGEN)) {
  test(`Kompatibilitaetsvertrag: ${gruppe} beginnen die Anweisungen mit dem unveraenderten Kern (erste 512 Zeichen)`, () => {
    for (const [profilId, draht] of profileDerGruppe(gruppe)) {
      assert.equal(draht.instructions.slice(0, ANWEISUNGEN_SICHER_GELESEN), anfang, profilId);
    }
  });
}

function zweckBefunde(draht) {
  const anfang = draht.instructions.slice(0, ANWEISUNGEN_SICHER_GELESEN);
  const amAnfang = [...CALL_PURPOSE_EXCLUSIONS.map((ausschluss) => ausschluss.full), NOT_PLACED];
  const placeCall = draht.tools.find((werkzeug) => werkzeug.name === "place_call");
  return [
    ...amAnfang.filter((text) => !anfang.includes(text)).map((text) => `"${text}" fehlt in den ersten ${ANWEISUNGEN_SICHER_GELESEN} Zeichen der Anweisungen`),
    ...(draht.instructions.includes(CALL_PURPOSE_RULE) ? [] : ["die volle Zweckregel fehlt in den Anweisungen"]),
    ...(placeCall?.description.includes(CALL_PURPOSE_SHORT_RULE) ? [] : ["die Kurzfassung der Zweckregel fehlt in place_call"]),
  ];
}

test("Kompatibilitaetsvertrag: jeder Assistent erfaehrt, wofuer Anrufe nicht erlaubt sind und dass ein nicht platzierter Anruf nicht wiederholt wird", () => {
  assert.ok(CALL_PURPOSE_EXCLUSIONS.length > 0, "die Zweckregel schliesst nichts aus");
  const befunde = alleGemessenen().flatMap(([profilId, draht]) => zweckBefunde(draht).map((befund) => `${profilId}: ${befund}`));
  assert.deepEqual(befunde, []);
});

test("Kompatibilitaetsvertrag: kein ausgelieferter Text nennt eine fremde Marke oder wirbt", () => {
  const befunde = alleGemessenen().flatMap(([profilId, draht]) =>
    ausgelieferteTexte(draht).flatMap(({ quelle, text }) =>
      [FREMDE_MARKEN, WERBEWOERTER].flatMap((muster) => text.match(muster)?.[0] ?? []).map((wort) => `${profilId}: ${quelle} enthaelt "${wort}"`),
    ),
  );
  assert.deepEqual(befunde, []);
});

test("Kompatibilitaetsvertrag: jedes Widget ruft und nennt nur Werkzeuge, die das Profil anbietet", () => {
  const befunde = [];
  for (const [profilId, draht] of alleGemessenen().filter(([id]) => PROFILE.find((profil) => profil.id === id).ui)) {
    const widgets = draht.resources.map(({ uri }) => ({ uri, html: draht.inhalte[uri] ?? "" }));
    const gerufen = widgets.flatMap(({ html }) => [...html.matchAll(WIDGET_WERKZEUG)]);
    assert.ok(gerufen.length > 0, `${profilId}: kein Widget ruft ein Werkzeug, die Pruefung waere leer`);
    for (const { uri, html } of widgets) {
      const namen = new Set([...genannteWerkzeuge(html), ...[...html.matchAll(WIDGET_WERKZEUG)].map(([, name]) => name)]);
      befunde.push(...nichtAngeboten([...namen], draht).map((name) => `${profilId}: ${uri} nennt ${name}`));
    }
  }
  assert.deepEqual(befunde, []);
});

test("Kompatibilitaetsvertrag: mit MCP_AUTH=off sagt jedes Werkzeug, dass es keine Anmeldung braucht", async () => {
  const { tools } = await legacySnapshotTestdatenbank({ MCP_AUTH: "off" });
  assert.ok(tools.length > 0, "tools/list liefert Werkzeuge");
  for (const werkzeug of tools) {
    assert.deepEqual(werkzeug.securitySchemes, [{ type: "noauth" }], `${werkzeug.name}: securitySchemes`);
  }
});

const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");

function abweichungen(antworten, aktuelleUri, alteUri) {
  const [aktuell] = antworten[aktuelleUri] ?? [];
  const [alt] = antworten[alteUri] ?? [];
  if (!aktuell?.text) return [`aktuelle Adresse zu ${alteUri} liefert kein Widget`];
  if (!alt) return [`${alteUri} ist nicht lesbar`];
  const erwartet = { text: aktuell.text, mimeType: aktuell.mimeType, _meta: aktuell._meta, uri: alteUri };
  return Object.keys(erwartet)
    .filter((feld) => !isDeepStrictEqual(alt[feld], erwartet[feld]))
    .map((feld) => `${alteUri} weicht im Feld ${feld} ab`);
}

function widgetBefunde(profilId, draht) {
  const gelistet = draht.resources.map((eintrag) => eintrag.uri);
  const genannt = [...new Set([...draht.tools.map(widgetUri).filter(Boolean), ...gelistet])];
  const ungelistet = genannt.filter((uri) => !gelistet.includes(uri));
  const unlesbar = genannt.filter((uri) => !draht.lesbar.includes(uri));
  const abweichend = HERMES_WIDGETS.flatMap((widgetId) => {
    const aktuell = gelistet.find((uri) => uri.startsWith(`ui://hermes/${widgetId}/`));
    return alteAdressen(widgetId).flatMap((uri) => abweichungen(draht.antworten, aktuell, uri));
  });
  return [
    ...ungelistet.map((uri) => `${profilId}: Werkzeug nennt eine URI, die resources/list nicht fuehrt: ${uri}`),
    ...unlesbar.map((uri) => `${profilId}: referenzierte oder gelistete URI nicht lesbar: ${uri}`),
    ...abweichend.map((befund) => `${profilId}: ${befund}`),
  ];
}

test("Kompatibilitaetsvertrag D2: auf jedem UI-Profil sind die genannten Widget-URIs lesbar und jede alte Adresse liefert text, mimeType und _meta des aktuellen Widgets unter der angefragten uri", () => {
  const befunde = [];
  for (const profil of PROFILE.filter((profil) => profil.ui)) {
    const draht = gemessen[profil.id];
    assert.ok(draht, `${profil.id} nicht gemessen (D1-Fall gescheitert)`);
    befunde.push(...widgetBefunde(profil.id, draht));
  }
  assert.deepEqual(befunde, [], `jede Adresse eines bekannten Widgets liefert dessen aktuelle Fassung: ${RUNBOOK_DATEI}#${RUNBOOK_ANKER.widget}`);
});

function abgeleitet(basis, operationen) {
  const kopie = structuredClone(basis);
  for (const { pfad, wert, entfernen } of operationen) {
    const eltern = pfad.slice(0, -1).reduce((knoten, schluessel) => knoten[schluessel], kopie);
    const letzter = pfad.at(-1);
    if (entfernen) delete eltern[letzter];
    else eltern[letzter] = structuredClone(wert);
  }
  return kopie;
}

const SICHERHEIT = [{ type: "oauth2", scopes: ["openid"] }];
const HINWEISE_SCHREIBEND = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
const HINWEISE_LESEND = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WIDGET_A = "ui://probe/a/v1.html";
const WIDGET_MIME = "text/html;profile=mcp-app";

const FIXTURE_DRAHT = {
  probe: {
    tools: [
      {
        name: "werkzeug_a",
        description: "Text ist kein Vertragsmerkmal",
        inputSchema: {
          type: "object",
          properties: { ziel: { type: "string" }, notiz: { type: "string" }, art: { type: "string", enum: ["x", "y"] } },
          required: ["ziel"],
          additionalProperties: false,
        },
        outputSchema: {
          type: "object",
          properties: { id: { type: "string" }, zeilen: { type: "array", items: { type: "string" } } },
          required: ["id", "zeilen"],
          additionalProperties: false,
        },
        annotations: HINWEISE_SCHREIBEND,
        execution: { taskSupport: "forbidden" },
        securitySchemes: SICHERHEIT,
        _meta: { ui: { resourceUri: WIDGET_A } },
      },
      {
        name: "werkzeug_b",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: HINWEISE_LESEND,
        securitySchemes: SICHERHEIT,
      },
    ],
    resources: [{ uri: WIDGET_A, mimeType: WIDGET_MIME }],
  },
};
const BASIS = standAusDraht(FIXTURE_DRAHT);

const PROFIL_P = ["profile", "probe"];
const WERKZEUG_A = ["werkzeuge", "werkzeug_a"];
const A_EIN = [...WERKZEUG_A, "eingabe"];
const A_AUS = [...WERKZEUG_A, "ausgabe"];
const setze = (pfad, wert) => ({ pfad, wert });
const entferne = (pfad) => ({ pfad, entfernen: true });

const KLASSIFIKATION = [
  ["identischer Stand", [], []],
  [
    "Werkzeug entfernt",
    [setze([...PROFIL_P, "werkzeuge"], ["werkzeug_a"]), entferne(["werkzeuge", "werkzeug_b"])],
    [["bruch", "Werkzeug entfernt"]],
  ],
  [
    "Werkzeug umbenannt",
    [
      setze([...PROFIL_P, "werkzeuge"], ["werkzeug_a", "werkzeug_c"]),
      setze(["werkzeuge", "werkzeug_c"], BASIS.werkzeuge.werkzeug_b),
      entferne(["werkzeuge", "werkzeug_b"]),
      setze([...PROFIL_P, "sicherheitsschemata"], { werkzeug_a: SICHERHEIT, werkzeug_c: SICHERHEIT }),
    ],
    [
      ["bruch", "Werkzeug entfernt"],
      ["additiv", "neues Werkzeug"],
    ],
  ],
  [
    "neues Pflichtfeld",
    [setze([...A_EIN, "properties", "pflicht"], { type: "string" }), setze([...A_EIN, "required"], ["pflicht", "ziel"])],
    [["bruch", "neues Pflichtfeld"]],
  ],
  ["bestehendes Feld wird Pflicht", [setze([...A_EIN, "required"], ["notiz", "ziel"])], [["bruch", "Feld wird Pflicht"]]],
  ["Pflicht an der Eingabe aufgehoben", [setze([...A_EIN, "required"], [])], [["bruch", "Feld nicht mehr Pflicht"]]],
  ["Typwechsel Eingabe", [setze([...A_EIN, "properties", "ziel", "type"], "number")], [["bruch", "eingabe: type geaendert"]]],
  [
    "optionale Eingabe-Eigenschaft entfernt",
    [entferne([...A_EIN, "properties", "notiz"])],
    [["bruch", "Eingabe-Eigenschaft entfernt"]],
  ],
  ["enum verengt", [setze([...A_EIN, "properties", "art", "enum"], ["x"])], [["bruch", "enum geaendert"]]],
  [
    "enum erweitert (fail-closed)",
    [setze([...A_EIN, "properties", "art", "enum"], ["x", "y", "z"])],
    [["bruch", "enum geaendert"]],
  ],
  [
    "additionalProperties geaendert",
    [setze([...A_EIN, "additionalProperties"], true)],
    [["bruch", "additionalProperties geaendert"]],
  ],
  [
    "Ausgabefeld entfernt",
    [entferne([...A_AUS, "properties", "zeilen"]), setze([...A_AUS, "required"], ["id"])],
    [["bruch", "Ausgabefeld entfernt"]],
  ],
  ["Ausgabefeld nicht mehr Pflicht", [setze([...A_AUS, "required"], ["id"])], [["bruch", "Feld nicht mehr Pflicht"]]],
  [
    "Typwechsel in Ausgabe-items",
    [setze([...A_AUS, "properties", "zeilen", "items", "type"], "number")],
    [["bruch", "ausgabe: type"]],
  ],
  ["outputSchema entfernt", [setze(A_AUS, null)], [["bruch", "Schema entfernt"]]],
  ["Annotation-Hint geaendert", [setze([...WERKZEUG_A, "hinweise", "destructiveHint"], false)], [["bruch", "destructiveHint"]]],
  ["execution geaendert", [setze([...WERKZEUG_A, "ausfuehrung"], null)], [["bruch", "execution"]]],
  [
    "securitySchemes geaendert",
    [setze([...PROFIL_P, "sicherheitsschemata", "werkzeug_b"], [{ type: "noauth" }])],
    [["bruch", "securitySchemes"]],
  ],
  [
    "Widget-URI geaendert",
    [setze([...PROFIL_P, "widgets", "werkzeug_a"], "ui://probe/a/v2.html")],
    [["bruch", "Widget-URI"]],
  ],
  ["Resource-URI entfernt", [setze([...PROFIL_P, "ressourcen"], [])], [["bruch", "Resource-URI entfernt"]]],
  [
    "neue optionale Eingabe",
    [setze([...A_EIN, "properties", "extra"], { type: "string" })],
    [["additiv", "neue optionale Eigenschaft"]],
  ],
  [
    "neues outputSchema, wo keins war",
    [setze(["werkzeuge", "werkzeug_b", "ausgabe"], { type: "object", properties: {} })],
    [["additiv", "Schema neu"]],
  ],
  [
    "neues Werkzeug",
    [
      setze([...PROFIL_P, "werkzeuge"], ["werkzeug_a", "werkzeug_b", "werkzeug_neu"]),
      setze(["werkzeuge", "werkzeug_neu"], BASIS.werkzeuge.werkzeug_b),
    ],
    [["additiv", "neues Werkzeug"]],
  ],
  [
    "neue Resource",
    [setze([...PROFIL_P, "ressourcen", 1], { uri: "ui://probe/b/v1.html", mimeType: WIDGET_MIME })],
    [["additiv", "neue Resource-URI"]],
  ],
];

function pruefeBefund(gefunden, [art, merkmal]) {
  assert.equal(gefunden.art, art, befundZeile(gefunden));
  assert.ok(gefunden.merkmal.includes(merkmal), `"${gefunden.merkmal}" nennt nicht "${merkmal}"`);
  assert.ok(Object.values(RUNBOOK_ANKER).includes(gefunden.runbook), "Runbook-Anker unbekannt");
}

for (const [name, operationen, erwartet] of KLASSIFIKATION) {
  test(`Kompatibilitaetsvertrag U1: ${name}`, () => {
    const befunde = klassifiziere(BASIS, abgeleitet(BASIS, operationen));
    assert.equal(befunde.length, erwartet.length, befunde.map(befundZeile).join("\n"));
    erwartet.forEach((erwartung, i) => pruefeBefund(befunde[i], erwartung));
  });
}

const ZEILEN_ITEMS = [...A_AUS, "properties", "zeilen", "items"];
const zeilenObjekt = (additionalProperties) =>
  abgeleitet(BASIS, [setze(ZEILEN_ITEMS, { type: "object", properties: { text: { type: "string" } }, additionalProperties })]);
const mitAlterAusgabe = (additionalProperties) => abgeleitet(BASIS, [setze([...A_AUS, "additionalProperties"], additionalProperties)]);
const NEU_OPTIONAL = [setze([...A_AUS, "properties", "neu"], { type: "string" })];
const NEU_PFLICHT = [...NEU_OPTIONAL, setze([...A_AUS, "required"], ["id", "neu", "zeilen"])];
const NEU_VERSCHACHTELT = [setze([...ZEILEN_ITEMS, "properties", "neu"], { type: "string" })];
const BRUCH_AP_FALSE = ["bruch", "ausgabe: neue Eigenschaft trotz additionalProperties false"];
const ADDITIV_AUSGABE = ["additiv", "ausgabe: neue Eigenschaft"];
const AUSGABE_ERWEITERT = [
  ["als Pflicht bei additionalProperties false ein Bruch", BASIS, NEU_PFLICHT, BRUCH_AP_FALSE],
  ["optional bei additionalProperties false ein Bruch", BASIS, NEU_OPTIONAL, BRUCH_AP_FALSE],
  ["verschachtelt (Objekt in items) bei additionalProperties false ein Bruch", zeilenObjekt(false), NEU_VERSCHACHTELT, BRUCH_AP_FALSE],
  ["bei additionalProperties als Teilschema ein Bruch (fail-closed)", mitAlterAusgabe({ type: "string" }), NEU_PFLICHT, ["bruch", "trotz additionalProperties"]],
  ["ohne additionalProperties additiv", abgeleitet(BASIS, [entferne([...A_AUS, "additionalProperties"])]), NEU_PFLICHT, ADDITIV_AUSGABE],
  ["bei additionalProperties true additiv", mitAlterAusgabe(true), NEU_PFLICHT, ADDITIV_AUSGABE],
  ["verschachtelt ohne additionalProperties additiv", zeilenObjekt(undefined), NEU_VERSCHACHTELT, ADDITIV_AUSGABE],
];

for (const [name, alt, operationen, erwartung] of AUSGABE_ERWEITERT) {
  test(`Kompatibilitaetsvertrag U1: neue Ausgabe-Eigenschaft ${name}`, () => {
    const befunde = klassifiziere(alt, abgeleitet(alt, operationen));
    assert.equal(befunde.length, 1, befunde.map(befundZeile).join("\n"));
    pruefeBefund(befunde[0], erwartung);
  });
}

test("Kompatibilitaetsvertrag U1: Beschreibungen und Titel sind kein Vertragsmerkmal", () => {
  const werkzeugA = ["probe", "tools", 0];
  const umformuliert = abgeleitet(FIXTURE_DRAHT, [
    setze([...werkzeugA, "description"], "voellig anderer Text"),
    setze([...werkzeugA, "title"], "Neuer Titel"),
    setze([...werkzeugA, "inputSchema", "properties", "ziel", "description"], "neu beschrieben"),
  ]);
  assert.equal(standSha256(standAusDraht(umformuliert)), standSha256(BASIS));
});

const ALL_OF_ZIEL = ["inputSchema", "properties", "ziel", "allOf"];
const UNBEKANNTE_SCHLUESSEL = [
  ["allOf an einer Eingabe-Eigenschaft", ALL_OF_ZIEL, [{ minLength: 1 }], "eingabe: allOf geaendert"],
  ["propertyNames an der Eingabe", ["inputSchema", "propertyNames"], { pattern: "^[a-z]+$" }, "eingabe: propertyNames geaendert"],
];
const setzeAnWerkzeugA = (pfad, wert) => abgeleitet(FIXTURE_DRAHT, [setze(["probe", "tools", 0, ...pfad], wert)]);

for (const [name, pfad, wert, merkmal] of UNBEKANNTE_SCHLUESSEL) {
  test(`Kompatibilitaetsvertrag U1: ${name} ist ein Bruch (fail-closed)`, () => {
    const befunde = klassifiziere(BASIS, standAusDraht(setzeAnWerkzeugA(pfad, wert)));
    assert.equal(befunde.length, 1, befunde.map(befundZeile).join("\n"));
    pruefeBefund(befunde[0], ["bruch", merkmal]);
  });
}

test("Kompatibilitaetsvertrag U1: allOf verschaerft ist ein Bruch, Text darin nicht", () => {
  const vorher = standAusDraht(setzeAnWerkzeugA(ALL_OF_ZIEL, [{ minLength: 1 }]));
  const verschaerft = standAusDraht(setzeAnWerkzeugA(ALL_OF_ZIEL, [{ minLength: 2 }]));
  const nurText = standAusDraht(setzeAnWerkzeugA(ALL_OF_ZIEL, [{ minLength: 1, description: "nur Text" }]));
  const befunde = klassifiziere(vorher, verschaerft);
  assert.equal(befunde.length, 1, befunde.map(befundZeile).join("\n"));
  pruefeBefund(befunde[0], ["bruch", "eingabe: allOf geaendert"]);
  assert.deepEqual(klassifiziere(vorher, nurText), []);
});

test("Kompatibilitaetsvertrag U1: Pfad-Divergenz desselben Werkzeugs wirft", () => {
  const abweichend = abgeleitet(FIXTURE_DRAHT.probe, [setze(["tools", 1, "annotations"], HINWEISE_SCHREIBEND)]);
  assert.throws(() => standAusDraht({ probe: FIXTURE_DRAHT.probe, probe_zwei: abweichend }), /Pfad-Divergenz: Werkzeug werkzeug_b/);
});

const MASTER_REFS = Object.freeze(["hermes/master", "upstream/master", "origin/master"]);

function gitIn(repo, argumente) {
  const lauf = runIn(repo, "git", argumente);
  if (lauf.status !== 0) throw new Error(`git ${argumente.join(" ")}: ${lauf.stderr}`);
  return lauf.stdout;
}

function masterBasis(repo) {
  const ref = MASTER_REFS.find((name) => runIn(repo, "git", ["rev-parse", "--verify", "-q", name]).status === 0);
  if (!ref) throw new Error(`kein master-Ref gefunden (gesucht: ${MASTER_REFS.join(", ")}) - vorher git fetch`);
  return gitIn(repo, ["merge-base", "HEAD", ref]).trim();
}

function letzteFassung(repo = ROOT) {
  const quelle = masterBasis(repo);
  const lese = (datei) => JSON.parse(gitIn(repo, ["show", `${quelle}:${datei}`]));
  const vertrag = lese(VERTRAG_RELATIV);
  return { quelle, vertrag, veroeffentlicht: vertrag.veroeffentlichung ? lese(VEROEFFENTLICHT_DATEI) : null };
}

const aufMaster = (vertrag, veroeffentlicht = null) => ({ quelle: "synthetischer-commit", vertrag, veroeffentlicht });

const ERSTFASSUNG = {
  datum: "2026-01-01",
  art: "erstfassung",
  begruendung: "Synthetische Erstfassung fuer die Positiv-Kontrollen der Kettenpruefung.",
  stand_sha256: standSha256(BASIS),
};
const SYNTHETISCHER_VERTRAG = { ...BASIS, aenderungen: [ERSTFASSUNG] };

test("Kompatibilitaetsvertrag U2: die committete Vertragsdatei hat eine gueltige Kette", () => {
  assert.deepEqual(pruefeKette(VERTRAG, letzteFassung()), []);
});

const KETTEN_KONTROLLEN = [
  ["Stand geaendert ohne neuen Eintrag", [entferne([...A_AUS, "properties", "zeilen"])], /letzter stand_sha256/],
  ["zu kurze Begruendung", [setze(["aenderungen", 0, "begruendung"], "neu gepinnt")], /begruendung kuerzer/],
  ["unbekannte art", [setze(["aenderungen", 0, "art"], "egal")], /unbekannte art/],
  ["leere Kette", [setze(["aenderungen"], [])], /aenderungen: leer/],
  ["Datum nicht ISO", [setze(["aenderungen", 0, "datum"], "27.09.2026")], /datum nicht/],
  ["Werkzeug im Katalog ohne Profil", [setze(["werkzeuge", "verwaist"], BASIS.werkzeuge.werkzeug_b)], /in keinem Profil/],
  ["zwei Eintraege mit gleichem Hash", [setze(["aenderungen", 1], { ...ERSTFASSUNG, art: "additiv" })], /gleicher stand_sha256/],
];

for (const [name, operationen, muster] of KETTEN_KONTROLLEN) {
  test(`Kompatibilitaetsvertrag U2: Kontrolle ${name} liefert einen Befund`, () => {
    const befunde = pruefeKette(abgeleitet(SYNTHETISCHER_VERTRAG, operationen), aufMaster(SYNTHETISCHER_VERTRAG));
    assert.ok(befunde.some((zeile) => muster.test(zeile)), `kein Befund ${muster}: ${JSON.stringify(befunde)}`);
  });
}

const STAND_BRUCH = abgeleitet(BASIS, [entferne([...A_EIN, "properties", "notiz"])]);
const STAND_ADDITIV = abgeleitet(BASIS, [setze([...A_EIN, "properties", "extra"], { type: "string" })]);
function vertragMitZweitemEintrag(stand, art) {
  const eintrag = { ...ERSTFASSUNG, art, stand_sha256: standSha256(stand) };
  return { ...stand, aenderungen: [ERSTFASSUNG, eintrag] };
}

const ART_KONTROLLEN = [
  ["Bruch als additiv eingetragen", STAND_BRUCH, "additiv", /art "additiv", die Klassifikation ergibt "bruch"/],
  ["Additives als bruch eingetragen", STAND_ADDITIV, "bruch", /art "bruch", die Klassifikation ergibt "additiv"/],
];

for (const [name, stand, art, muster] of ART_KONTROLLEN) {
  test(`Kompatibilitaetsvertrag U2: Kontrolle ${name} liefert einen Befund`, () => {
    const befunde = pruefeKette(vertragMitZweitemEintrag(stand, art), aufMaster(SYNTHETISCHER_VERTRAG));
    assert.ok(befunde.some((zeile) => muster.test(zeile)), `kein Befund ${muster}: ${JSON.stringify(befunde)}`);
  });
}

test("Kompatibilitaetsvertrag U2: art passend zur Klassifikation ist gueltig (Gegenprobe)", () => {
  assert.deepEqual(pruefeKette(vertragMitZweitemEintrag(STAND_BRUCH, "bruch"), aufMaster(SYNTHETISCHER_VERTRAG)), []);
  assert.deepEqual(pruefeKette(vertragMitZweitemEintrag(STAND_ADDITIV, "additiv"), aufMaster(SYNTHETISCHER_VERTRAG)), []);
});

const STAND_UMSORTIERT = abgeleitet(BASIS, [setze([...PROFIL_P, "werkzeuge"], ["werkzeug_b", "werkzeug_a"])]);

test("Kompatibilitaetsvertrag U2: ein neuer Eintrag ohne geaendertes Vertragsmerkmal liefert einen Befund", () => {
  assert.deepEqual(pruefeKette(vertragMitZweitemEintrag(STAND_UMSORTIERT, "additiv"), aufMaster(SYNTHETISCHER_VERTRAG)), [
    "aenderungen[1]: keine Aenderung eines Vertragsmerkmals gegenueber dem Vorgaenger",
  ]);
});

test("Kompatibilitaetsvertrag U2: zwei neue Eintraege in einem PR liefern einen Befund", () => {
  const stand = abgeleitet(STAND_ADDITIV, [setze([...A_EIN, "properties", "zweites_extra"], { type: "string" })]);
  const eintraege = [STAND_ADDITIV, stand].map((neu) => ({ ...ERSTFASSUNG, art: "additiv", stand_sha256: standSha256(neu) }));
  assert.deepEqual(pruefeKette({ ...stand, aenderungen: [ERSTFASSUNG, ...eintraege] }, aufMaster(SYNTHETISCHER_VERTRAG)), [
    "aenderungen: 2 neue Eintraege gegenueber synthetischer-commit - je PR nur einer, oder master-Ref veraltet: git fetch",
  ]);
});

const NEUE_ERSTFASSUNG = {
  datum: "2026-02-02",
  art: "erstfassung",
  begruendung: "Neue Erstfassung, die die bisherige Kette samt allen Eintraegen ersetzt.",
  stand_sha256: standSha256(STAND_BRUCH),
};
const MIT_BRUCH = vertragMitZweitemEintrag(STAND_BRUCH, "bruch");
const ERSTFASSUNG_UMFORMULIERT = { ...ERSTFASSUNG, begruendung: `${ERSTFASSUNG.begruendung} Nachtraeglich geaendert.` };
const ANHAENGE_KONTROLLEN = [
  ["Bruch mit ueberschriebenem Hash der Erstfassung", SYNTHETISCHER_VERTRAG, [{ ...ERSTFASSUNG, stand_sha256: standSha256(STAND_BRUCH) }]],
  ["Kette durch eine neue Erstfassung ersetzt", SYNTHETISCHER_VERTRAG, [NEUE_ERSTFASSUNG]],
  ["nur die Begruendung eines alten Eintrags geaendert", MIT_BRUCH, [ERSTFASSUNG_UMFORMULIERT, MIT_BRUCH.aenderungen[1]]],
];

for (const [name, master, aenderungen] of ANHAENGE_KONTROLLEN) {
  test(`Kompatibilitaetsvertrag U2: Kontrolle ${name} liefert einen Befund`, () => {
    assert.deepEqual(pruefeKette({ ...STAND_BRUCH, aenderungen }, aufMaster(master)), [
      "aenderungen[0]: weicht vom committeten Stand synthetischer-commit ab - bestehende Eintraege nie aendern, nur anhaengen",
    ]);
  });
}

test("Kompatibilitaetsvertrag U2: Kontrolle Kette gekuerzt liefert einen Befund", () => {
  assert.deepEqual(pruefeKette(SYNTHETISCHER_VERTRAG, aufMaster(MIT_BRUCH)), [
    "aenderungen: kuerzer als im committeten Stand synthetischer-commit - bestehende Eintraege nie entfernen",
  ]);
});

const MARKE_BASIS = Object.freeze({ datum: "2026-01-02", stand_sha256: standSha256(BASIS) });
const WIDGET_A2 = "ui://probe/a/v2.html";
const STAND_OHNE_B = abgeleitet(BASIS, [setze([...PROFIL_P, "werkzeuge"], ["werkzeug_a"]), entferne(["werkzeuge", "werkzeug_b"])]);
const STAND_WIDGET_NEU = abgeleitet(BASIS, [
  setze([...PROFIL_P, "widgets", "werkzeug_a"], WIDGET_A2),
  setze([...PROFIL_P, "ressourcen"], [{ uri: WIDGET_A2, mimeType: WIDGET_MIME }]),
]);
const WERKZEUG_C = abgeleitet(BASIS.werkzeuge.werkzeug_a, [entferne(["eingabe", "properties", "ziel"]), setze(["eingabe", "required"], [])]);
const STAND_UMBENANNT = abgeleitet(BASIS, [
  setze([...PROFIL_P, "werkzeuge"], ["werkzeug_b", "werkzeug_c"]),
  setze(["werkzeuge", "werkzeug_c"], WERKZEUG_C),
  entferne(["werkzeuge", "werkzeug_a"]),
  setze([...PROFIL_P, "sicherheitsschemata"], { werkzeug_b: SICHERHEIT, werkzeug_c: SICHERHEIT }),
  setze([...PROFIL_P, "widgets"], { werkzeug_c: WIDGET_A2 }),
  setze([...PROFIL_P, "ressourcen"], [{ uri: WIDGET_A2, mimeType: WIDGET_MIME }]),
]);

function nachVeroeffentlichung(stand, marke = MARKE_BASIS) {
  const art = klassifiziere(BASIS, stand).some((eintrag) => eintrag.art === "bruch") ? "bruch" : "additiv";
  return { ...vertragMitZweitemEintrag(stand, art), veroeffentlichung: marke };
}

test("Kompatibilitaetsvertrag U5: die committete Vertragsdatei verletzt die Veroeffentlichungs-Sperre nicht", () => {
  const befunde = veroeffentlichungsBefunde({ vertrag: VERTRAG, veroeffentlicht: VEROEFFENTLICHT }, letzteFassung());
  assert.deepEqual(befunde, [], `Sperre nach der Veroeffentlichung: ${RUNBOOK_DATEI}#${RUNBOOK_ANKER.sperre}`);
});

const markeAuf = (stand) => ({ datum: "2026-01-03", stand_sha256: standSha256(stand) });
const BASIS_VEROEFFENTLICHT = { ...SYNTHETISCHER_VERTRAG, veroeffentlichung: MARKE_BASIS };
const MASTER_OHNE_MARKE = aufMaster(SYNTHETISCHER_VERTRAG);
const MASTER_MIT_MARKE = aufMaster(BASIS_VEROEFFENTLICHT, BASIS);

test("Kompatibilitaetsvertrag U5: ohne Marke und ohne veroeffentlichte Datei ist nichts gesperrt", () => {
  assert.deepEqual(veroeffentlichungsBefunde({ vertrag: SYNTHETISCHER_VERTRAG, veroeffentlicht: null }, MASTER_OHNE_MARKE), []);
});

test("Kompatibilitaetsvertrag U5: eine veroeffentlichte Datei ohne Marke liefert einen Befund", () => {
  assert.deepEqual(veroeffentlichungsBefunde({ vertrag: SYNTHETISCHER_VERTRAG, veroeffentlicht: BASIS }, MASTER_OHNE_MARKE), [
    "veroeffentlichung: docs/mcp-vertrag-veroeffentlicht.json vorhanden, aber keine Marke gesetzt",
  ]);
});

test("Kompatibilitaetsvertrag U5: eine Marke ohne veroeffentlichte Datei liefert genau diesen Befund", () => {
  assert.deepEqual(veroeffentlichungsBefunde({ vertrag: BASIS_VEROEFFENTLICHT, veroeffentlicht: null }, MASTER_MIT_MARKE), [
    "veroeffentlichung: docs/mcp-vertrag-veroeffentlicht.json fehlt - die Datei gehoert in denselben PR wie die Marke",
  ]);
});

const UNPASSENDE_DATEIEN = [
  ["mit einem anderen Stand als die Marke", STAND_BRUCH],
  ["ohne Profile", { werkzeuge: BASIS.werkzeuge }],
];

for (const [name, datei] of UNPASSENDE_DATEIEN) {
  test(`Kompatibilitaetsvertrag U5: eine veroeffentlichte Datei ${name} liefert genau diesen Befund`, () => {
    assert.deepEqual(veroeffentlichungsBefunde({ vertrag: BASIS_VEROEFFENTLICHT, veroeffentlicht: datei }, MASTER_MIT_MARKE), [
      `veroeffentlichung: docs/mcp-vertrag-veroeffentlicht.json passt nicht zum stand_sha256 der Marke (${standSha256(datei)})`,
    ]);
  });
}

test("Kompatibilitaetsvertrag U5: eine Marke mit Datum in anderer Form als JJJJ-MM-TT liefert einen Befund", () => {
  const vertrag = { ...SYNTHETISCHER_VERTRAG, veroeffentlichung: { ...MARKE_BASIS, datum: "02.01.2026" } };
  assert.deepEqual(veroeffentlichungsBefunde({ vertrag, veroeffentlicht: BASIS }, MASTER_OHNE_MARKE), [
    "veroeffentlichung: datum nicht JJJJ-MM-TT",
  ]);
});

test("Kompatibilitaetsvertrag U5: die erste Marke auf einem Stand, der schon auf master war, ist gueltig", () => {
  assert.deepEqual(veroeffentlichungsBefunde({ vertrag: BASIS_VEROEFFENTLICHT, veroeffentlicht: BASIS }, MASTER_OHNE_MARKE), []);
});

const GESPERRT_WERKZEUG = /gesperrt nach der Veroeffentlichung.*Werkzeug entfernt oder umbenannt/;
const SPERR_KONTROLLEN = [
  ["entfernte Eingabe-Eigenschaft", STAND_BRUCH, /gesperrt nach der Veroeffentlichung.*Eigenschaft/],
  ["entferntes Werkzeug", STAND_OHNE_B, GESPERRT_WERKZEUG],
  ["umbenanntes Werkzeug ohne Pflichtfeld", STAND_UMBENANNT, GESPERRT_WERKZEUG],
  ["Widget-Versionssprung", STAND_WIDGET_NEU, /gesperrt nach der Veroeffentlichung.*Widget-URI/],
];

for (const [name, stand, muster] of SPERR_KONTROLLEN) {
  test(`Kompatibilitaetsvertrag U5: Kontrolle ${name} liefert einen Befund`, () => {
    const befunde = veroeffentlichungsBefunde({ vertrag: nachVeroeffentlichung(stand), veroeffentlicht: BASIS }, MASTER_MIT_MARKE);
    assert.ok(befunde.some((zeile) => muster.test(zeile)), `kein Befund ${muster}: ${JSON.stringify(befunde)}`);
  });
}

test("Kompatibilitaetsvertrag U5: neue optionale Eigenschaft ist nach der Veroeffentlichung erlaubt (Gegenprobe)", () => {
  const vertrag = nachVeroeffentlichung(STAND_ADDITIV);
  assert.deepEqual(veroeffentlichungsBefunde({ vertrag, veroeffentlicht: BASIS }, MASTER_MIT_MARKE), []);
});

const ADDITIV_VEROEFFENTLICHT = aufMaster(nachVeroeffentlichung(STAND_ADDITIV, markeAuf(STAND_ADDITIV)), STAND_ADDITIV);

test("Kompatibilitaetsvertrag U5: eine entfernte Marke liefert einen Befund", () => {
  const vertrag = nachVeroeffentlichung(STAND_ADDITIV, null);
  assert.deepEqual(veroeffentlichungsBefunde({ vertrag, veroeffentlicht: null }, ADDITIV_VEROEFFENTLICHT), [
    "veroeffentlichung: entfernt, stand in synthetischer-commit - die Marke wandert nur vorwaerts",
  ]);
});

test("Kompatibilitaetsvertrag U5: eine auf einen aelteren Stand zurueckgesetzte Marke liefert einen Befund", () => {
  const befunde = veroeffentlichungsBefunde({ vertrag: nachVeroeffentlichung(STAND_ADDITIV), veroeffentlicht: BASIS }, ADDITIV_VEROEFFENTLICHT);
  const erwartet = "veroeffentlichung: zeigt auf einen aelteren Stand als in synthetischer-commit - nur vorwaerts";
  assert.ok(befunde.includes(erwartet), `kein Befund "${erwartet}": ${JSON.stringify(befunde)}`);
});

const NICHT_AUF_MASTER = [
  ["die erste Marke auf einem erst im selben PR angehaengten Stand", MASTER_OHNE_MARKE],
  ["eine Marke, die auf einen erst im selben PR angehaengten Stand vorrueckt,", MASTER_MIT_MARKE],
];

for (const [name, master] of NICHT_AUF_MASTER) {
  test(`Kompatibilitaetsvertrag U5: ${name} liefert einen Befund`, () => {
    const vertrag = nachVeroeffentlichung(STAND_ADDITIV, markeAuf(STAND_ADDITIV));
    assert.deepEqual(veroeffentlichungsBefunde({ vertrag, veroeffentlicht: STAND_ADDITIV }, master), [
      `veroeffentlichung: ${standSha256(STAND_ADDITIV)} steht nicht in der Aenderungskette von synthetischer-commit - ` +
        "erst den Stand auf master bringen, die Marke erst nach der Freigabe setzen",
    ]);
  });
}

const VORRUECKEN_UEBER_BRUCH = [
  ["eine entfernte Eingabe-Eigenschaft", STAND_BRUCH, /bricht den in synthetischer-commit veroeffentlichten Stand.*Eigenschaft/],
  ["einen Widget-Sprung", STAND_WIDGET_NEU, /bricht den in synthetischer-commit veroeffentlichten Stand.*Widget-URI/],
];

for (const [name, stand, muster] of VORRUECKEN_UEBER_BRUCH) {
  test(`Kompatibilitaetsvertrag U5: eine Marke, die ueber ${name} vorrueckt, liefert einen Befund, auch wenn der Stand schon auf master war`, () => {
    const vertrag = nachVeroeffentlichung(stand, markeAuf(stand));
    const master = aufMaster(nachVeroeffentlichung(stand), BASIS);
    const befunde = veroeffentlichungsBefunde({ vertrag, veroeffentlicht: stand }, master);
    assert.ok(befunde.some((zeile) => muster.test(zeile)), `kein Befund ${muster}: ${JSON.stringify(befunde)}`);
  });
}

test("Kompatibilitaetsvertrag U5: die Marke darf auf den freigegebenen Stand vorruecken, wenn master danach vertraeglich weitergewachsen ist", () => {
  const spaeter = abgeleitet(STAND_ADDITIV, [setze([...A_EIN, "properties", "zweites_extra"], { type: "string" })]);
  const eintraege = [STAND_ADDITIV, spaeter].map((stand) => ({ ...ERSTFASSUNG, art: "additiv", stand_sha256: standSha256(stand) }));
  const weitergewachsen = { ...spaeter, aenderungen: [ERSTFASSUNG, ...eintraege], veroeffentlichung: MARKE_BASIS };
  const vertrag = { ...weitergewachsen, veroeffentlichung: markeAuf(STAND_ADDITIV) };
  assert.deepEqual(veroeffentlichungsBefunde({ vertrag, veroeffentlicht: STAND_ADDITIV }, aufMaster(weitergewachsen, BASIS)), []);
});

const adresseMitKennung = (widgetId, inhalt) => `ui://hermes/${widgetId}/${sha256Hex(inhalt)}.html`;
const adresseImVertrag = (widgetId) => `ui://hermes/${widgetId}/{kennung}.html`;
const CALL_ALT = adresseMitKennung(WIDGET_CALL, "call wie veroeffentlicht");
const CALL_NEU = adresseMitKennung(WIDGET_CALL, "call nach einer Aenderung");
const [CALL_OHNE_KENNUNG] = alteAdressen(WIDGET_CALL);

function drahtMitCall(...callAdressen) {
  const [werkzeugA, werkzeugB] = FIXTURE_DRAHT.probe.tools;
  const mitWidget = { ...werkzeugA, _meta: { ui: { resourceUri: callAdressen[0] } } };
  const resources = callAdressen.map((uri) => ({ uri, mimeType: WIDGET_MIME }));
  return { probe: { tools: [mitWidget, werkzeugB], resources } };
}

test("Kompatibilitaetsvertrag U1: eine Widget-Aenderung aendert weder den Stand noch seinen stand_sha256", () => {
  const vorher = standAusDraht(drahtMitCall(CALL_ALT));
  const nachher = standAusDraht(drahtMitCall(CALL_NEU));
  assert.deepEqual(klassifiziere(vorher, nachher), []);
  assert.equal(standSha256(nachher), standSha256(vorher));
});

test("Kompatibilitaetsvertrag U1: die weiter ausgelieferte alte Fassung neben der neuen aendert den Stand nicht", () => {
  const nurNeu = standAusDraht(drahtMitCall(CALL_NEU));
  const mitAlter = standAusDraht(drahtMitCall(CALL_NEU, CALL_ALT));
  assert.equal(standSha256(mitAlter), standSha256(nurNeu), "alte und neue Adresse desselben Widgets sind im Stand eine Ressource");
});

test("Kompatibilitaetsvertrag U1: eine Widget-Adresse in anderer Form ist ein Befund Widget-URI geaendert oder entfernt", () => {
  const befunde = klassifiziere(standAusDraht(drahtMitCall(CALL_ALT)), standAusDraht(drahtMitCall(CALL_OHNE_KENNUNG)));
  const imVertrag = adresseImVertrag(WIDGET_CALL);
  assert.deepEqual(
    befunde.map(({ art, merkmal, detail }) => [art, merkmal, detail]),
    [
      ["bruch", "Widget-URI geaendert oder entfernt", `${imVertrag} -> ${CALL_OHNE_KENNUNG}`],
      ["bruch", "Resource-URI entfernt", imVertrag],
      ["additiv", "neue Resource-URI", CALL_OHNE_KENNUNG],
    ],
    "die Adresse mit Versionsnummer faellt am Werkzeug und in der Ressourcenliste auf",
  );
});

const STAND_VIER_WIDGETS = abgeleitet(BASIS, [
  setze([...PROFIL_P, "widgets", "werkzeug_a"], adresseImVertrag(WIDGET_CALL)),
  setze([...PROFIL_P, "ressourcen"], HERMES_WIDGETS.map((widgetId) => ({ uri: adresseImVertrag(widgetId), mimeType: WIDGET_MIME }))),
]);
const MARKE_M = Object.freeze({ datum: "2026-01-03", stand_sha256: standSha256(STAND_VIER_WIDGETS) });
const MARKE_M_SPAETER = Object.freeze({ ...MARKE_M, datum: "2026-01-04" });
const vierUnter = (marke) => nachVeroeffentlichung(STAND_VIER_WIDGETS, marke);
const sperreVier = (vertrag, markeAufMaster) =>
  veroeffentlichungsBefunde({ vertrag, veroeffentlicht: STAND_VIER_WIDGETS }, aufMaster(vierUnter(markeAufMaster), STAND_VIER_WIDGETS));

const RESSOURCEN_OHNE_CALL = HERMES_WIDGETS.filter((widgetId) => widgetId !== WIDGET_CALL).map((widgetId) => ({
  uri: adresseImVertrag(widgetId),
  mimeType: WIDGET_MIME,
}));
const WIDGET_BRUECHE = [
  ["ein Werkzeug traegt ein anderes Widget", [setze([...PROFIL_P, "widgets", "werkzeug_a"], adresseImVertrag("calls"))], "Widget-URI geaendert oder entfernt"],
  ["ein Werkzeug traegt kein Widget mehr", [entferne([...PROFIL_P, "widgets", "werkzeug_a"])], "Widget-URI geaendert oder entfernt"],
  [
    "eine Widget-Ressource entfaellt",
    [setze([...PROFIL_P, "ressourcen"], RESSOURCEN_OHNE_CALL)],
    "Resource-URI entfernt",
  ],
];

for (const [name, operationen, merkmal] of WIDGET_BRUECHE) {
  test(`Kompatibilitaetsvertrag U5: Kontrolle ${name} bleibt gesperrt`, () => {
    const stand = abgeleitet(STAND_VIER_WIDGETS, operationen);
    const vertrag = vierUnter(MARKE_M);
    const eintrag = { ...ERSTFASSUNG, art: "bruch", stand_sha256: standSha256(stand) };
    const geaendert = { ...vertrag, ...stand, aenderungen: [...vertrag.aenderungen, eintrag] };
    const befunde = sperreVier(geaendert, MARKE_M);
    assert.equal(befunde.length, 1, `der Bruch am veroeffentlichten Widget muss gesperrt sein: ${befunde.join("\n")}`);
    assert.ok(befunde[0].startsWith("gesperrt nach der Veroeffentlichung") && befunde[0].includes(merkmal), befunde[0]);
  });
}

test("Kompatibilitaetsvertrag U5: Kontrolle gleicher Stand mit frueherem datum als die bisherige Marke liefert einen Befund", () => {
  assert.deepEqual(sperreVier(vierUnter(MARKE_M), MARKE_M_SPAETER), [
    "veroeffentlichung: zeigt bei gleichem Stand auf ein frueheres datum als in synthetischer-commit - nur vorwaerts",
  ]);
});

test("Kompatibilitaetsvertrag U5: Marke bei gleichem Stand per datum vorgerueckt ist gueltig (Gegenprobe)", () => {
  assert.deepEqual(sperreVier(vierUnter(MARKE_M_SPAETER), MARKE_M), []);
});

const PROBE_IDENTITAET = ["-c", "user.name=Probe", "-c", "user.email=probe@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];
const STAND_M1 = abgeleitet(BASIS, [setze([...A_EIN, "properties", "von_master_eins"], { type: "string" })]);
const STAND_M2 = abgeleitet(STAND_M1, [setze([...A_EIN, "properties", "von_master_zwei"], { type: "string" })]);
const STAND_ZWEIG_VOR_MERGE = abgeleitet(BASIS, [setze([...A_EIN, "properties", "vom_zweig"], { type: "string" })]);
const STAND_ZWEIG_NACH_MERGE = abgeleitet(STAND_M2, [setze([...A_EIN, "properties", "vom_zweig"], { type: "string" })]);
const additiverEintrag = (stand, datum) => ({
  datum,
  art: "additiv",
  begruendung: "Synthetischer additiver Eintrag fuer die Historie aus einem temporaeren git-Repo.",
  stand_sha256: standSha256(stand),
});
const EINTRAG_M1 = additiverEintrag(STAND_M1, "2026-01-04");
const EINTRAG_M2 = additiverEintrag(STAND_M2, "2026-01-05");
const EINTRAG_ZWEIG_VOR_MERGE = additiverEintrag(STAND_ZWEIG_VOR_MERGE, "2026-01-06");
const EINTRAG_ZWEIG_NACH_MERGE = additiverEintrag(STAND_ZWEIG_NACH_MERGE, "2026-01-06");
const MARKE_M1 = Object.freeze({ datum: "2026-01-04", stand_sha256: standSha256(STAND_M1) });
const alsDatei = (inhalt) => `${JSON.stringify(inhalt, null, JSON_EINRUECKUNG)}\n`;
const vertragsDatei = (stand, aenderungen, marke = MARKE_BASIS) => alsDatei({ ...stand, aenderungen, veroeffentlichung: marke });
const BASIS_DATEIEN = Object.freeze({
  [VERTRAG_RELATIV]: vertragsDatei(BASIS, [ERSTFASSUNG]),
  [VEROEFFENTLICHT_DATEI]: alsDatei(BASIS),
});
const ENDFASSUNG = Object.freeze({
  stand: STAND_ZWEIG_NACH_MERGE,
  aenderungen: [ERSTFASSUNG, EINTRAG_M1, EINTRAG_M2, EINTRAG_ZWEIG_NACH_MERGE],
});

function gitProbe(repo, ...argumente) {
  return gitIn(repo, [...PROBE_IDENTITAET, ...argumente]).trim();
}

function schreibeVertrag(repo, { stand, aenderungen, marke }) {
  fs.writeFileSync(path.join(repo, VERTRAG_RELATIV), vertragsDatei(stand, aenderungen, marke));
}

const leseVertrag = (repo) => JSON.parse(fs.readFileSync(path.join(repo, VERTRAG_RELATIV), "utf8"));

function zweigMitHereingeholtemMaster(kontext) {
  const repo = probeRepository(kontext, BASIS_DATEIEN);
  gitProbe(repo, "branch", "-M", "master");
  gitProbe(repo, "checkout", "-q", "-b", "zweig");
  schreibeVertrag(repo, { stand: STAND_ZWEIG_VOR_MERGE, aenderungen: [ERSTFASSUNG, EINTRAG_ZWEIG_VOR_MERGE] });
  commitAll(repo, "Zweig haengt seinen Eintrag an");
  gitProbe(repo, "checkout", "-q", "master");
  schreibeVertrag(repo, { stand: STAND_M1, aenderungen: [ERSTFASSUNG, EINTRAG_M1] });
  commitAll(repo, "master haengt M1 an");
  schreibeVertrag(repo, { stand: STAND_M2, aenderungen: [ERSTFASSUNG, EINTRAG_M1, EINTRAG_M2] });
  commitAll(repo, "master haengt M2 an");
  gitProbe(repo, "update-ref", "refs/remotes/hermes/master", "master");
  gitProbe(repo, "checkout", "-q", "zweig");
  gitProbe(repo, "merge", "-q", "-s", "ours", "--no-ff", "--no-commit", "master");
  schreibeVertrag(repo, ENDFASSUNG);
  commitAll(repo, "master hereingeholt");
  return { repo, vertrag: leseVertrag(repo) };
}

test("Kompatibilitaetsvertrag U2/U5: Zweig mit hereingeholtem master und eigenem Eintrag am Ende ist gueltig", (kontext) => {
  const { repo, vertrag } = zweigMitHereingeholtemMaster(kontext);
  const master = letzteFassung(repo);
  const kette = pruefeKette(vertrag, master);
  assert.deepEqual(kette, [], `U2 muss nach dem Hereinholen von master gruen sein: ${kette.join("\n")}`);
  const gesperrt = veroeffentlichungsBefunde({ vertrag, veroeffentlicht: BASIS }, master);
  assert.deepEqual(gesperrt, [], `U5 muss die Marke der Erstfassung gegen master gelten lassen: ${gesperrt.join("\n")}`);
});

function klonMitZweiCommits(kontext) {
  const quelle = probeRepository(kontext, BASIS_DATEIEN);
  schreibeVertrag(quelle, { stand: STAND_M1, aenderungen: [ERSTFASSUNG, EINTRAG_M1] });
  commitAll(quelle, "master haengt M1 an");
  schreibeVertrag(quelle, { stand: STAND_M2, aenderungen: [ERSTFASSUNG, EINTRAG_M1, EINTRAG_M2] });
  commitAll(quelle, "master haengt M2 an");
  schreibeVertrag(quelle, { ...ENDFASSUNG, marke: MARKE_M1 });
  fs.writeFileSync(path.join(quelle, VEROEFFENTLICHT_DATEI), alsDatei(STAND_M1));
  commitAll(quelle, "PR haengt seinen Eintrag an und rueckt die Marke auf M1 vor");
  const repo = path.join(probeDirectory(kontext, {}), "klon");
  gitIn(quelle, ["clone", "-q", "--depth", "2", pathToFileURL(quelle).href, repo]);
  gitIn(repo, ["update-ref", "refs/remotes/origin/master", "HEAD^1"]);
  assert.equal(gitProbe(repo, "rev-list", "--count", "HEAD"), "2", "der Klon darf nur zwei Commits haben");
  return { repo, master: gitProbe(repo, "rev-parse", "origin/master"), vertrag: leseVertrag(repo) };
}

test("Kompatibilitaetsvertrag U2: im Klon mit zwei Commits ist ein richtig angehaengter Eintrag gueltig", (kontext) => {
  const { repo, vertrag } = klonMitZweiCommits(kontext);
  assert.deepEqual(pruefeKette(vertrag, letzteFassung(repo)), []);
});

test("Kompatibilitaetsvertrag U2: im Klon mit zwei Commits liefert ein geaenderter alter Eintrag einen Befund mit dem master-Commit", (kontext) => {
  const { repo, master, vertrag } = klonMitZweiCommits(kontext);
  const geaendert = abgeleitet(vertrag, [setze(["aenderungen", 0], ERSTFASSUNG_UMFORMULIERT)]);
  assert.deepEqual(pruefeKette(geaendert, letzteFassung(repo)), [
    `aenderungen[0]: weicht vom committeten Stand ${master} ab - bestehende Eintraege nie aendern, nur anhaengen`,
  ]);
});

test("Kompatibilitaetsvertrag U5: im Klon mit zwei Commits darf die Marke auf einen freigegebenen Stand vorruecken", (kontext) => {
  const { repo, vertrag } = klonMitZweiCommits(kontext);
  assert.deepEqual(vertrag.veroeffentlichung, MARKE_M1, "der PR setzt die Marke auf M1");
  assert.deepEqual(veroeffentlichungsBefunde({ vertrag, veroeffentlicht: STAND_M1 }, letzteFassung(repo)), []);
});

test("Kompatibilitaetsvertrag U5: im Klon mit zwei Commits kommt der bisher veroeffentlichte Stand von master, nicht aus dem PR", (kontext) => {
  const { repo } = klonMitZweiCommits(kontext);
  assert.equal(standSha256(letzteFassung(repo).veroeffentlicht), standSha256(BASIS));
});

test("Kompatibilitaetsvertrag U5: im Klon mit zwei Commits liefert eine entfernte Marke einen Befund mit dem master-Commit", (kontext) => {
  const { repo, master, vertrag } = klonMitZweiCommits(kontext);
  const ohneMarke = { ...vertrag, veroeffentlichung: null };
  assert.deepEqual(veroeffentlichungsBefunde({ vertrag: ohneMarke, veroeffentlicht: null }, letzteFassung(repo)), [
    `veroeffentlichung: entfernt, stand in ${master} - die Marke wandert nur vorwaerts`,
  ]);
});

test("Kompatibilitaetsvertrag U2/U5: ohne master-Ref wirft das Lesen der Historie statt still auf HEAD zu pruefen", (kontext) => {
  const repo = probeRepository(kontext, { [VERTRAG_RELATIV]: vertragsDatei(BASIS, [ERSTFASSUNG]) });
  assert.throws(() => letzteFassung(repo), { message: /hermes\/master, upstream\/master, origin\/master/ });
});

test("Kompatibilitaetsvertrag U2: fehlt die Vertragsdatei auf master, wirft das Lesen statt still gruen zu sein", (kontext) => {
  const repo = probeRepository(kontext, { "README.md": "ohne Vertrag\n" });
  gitIn(repo, ["update-ref", "refs/remotes/origin/master", "HEAD"]);
  assert.throws(() => letzteFassung(repo), { message: /git show .*docs\/mcp-vertrag\.json/ });
});

test("Kompatibilitaetsvertrag U5: fehlt auf master die veroeffentlichte Datei trotz Marke, wirft das Lesen statt still gruen zu sein", (kontext) => {
  const repo = probeRepository(kontext, { [VERTRAG_RELATIV]: vertragsDatei(BASIS, [ERSTFASSUNG]) });
  gitIn(repo, ["update-ref", "refs/remotes/origin/master", "HEAD"]);
  assert.throws(() => letzteFassung(repo), { message: /git show .*docs\/mcp-vertrag-veroeffentlicht\.json/ });
});
