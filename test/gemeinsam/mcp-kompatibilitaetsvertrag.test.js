import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../helpers.js";
import { commitAll, probeRepository, runIn } from "./umgebung.mjs";
import { WIDGET_CALL, widgetHtml } from "../../src/ui/widget-catalog.ts";
import {
  legacySnapshotPglite,
  oauthSnapshotPglite,
  stdioSnapshot,
  tokenSnapshotPglite,
  CONSULT_ON,
  OAUTH_SUBJECT,
  NO_TENANT_SUBJECT,
} from "../mcp-draht-pfade.js";
import {
  RUNBOOK_ANKER,
  befundZeile,
  drahtAdressenBefunde,
  fehlendeVeroeffentlichteUris,
  geschuetzteUriBefunde,
  kanonisch,
  klassifiziere,
  pruefeKette,
  runbookBefunde,
  standAusDraht,
  standSha256,
  teilstand,
  veroeffentlichungsBefunde,
  widgetUri,
  widgetUriTeile,
} from "../mcp-vertrag-pruefung.js";

const VERTRAG_RELATIV = "docs/mcp-vertrag.json";
const VERTRAG_PFAD = path.join(ROOT, VERTRAG_RELATIV);
const RUNBOOK_DATEI = "docs/RUNBOOK-MCP-UPDATE.md";
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const UI_ON = Object.freeze({ MCP_UI_ENABLED: "true" });
const JSON_EINRUECKUNG = 2;

const LEERER_VERTRAG = { profile: {}, werkzeuge: {}, veroeffentlichte_widget_uris: [], aenderungen: [] };
const VERTRAG = fs.existsSync(VERTRAG_PFAD) ? JSON.parse(fs.readFileSync(VERTRAG_PFAD, "utf8")) : LEERER_VERTRAG;
const MIT_RESSOURCEN = Object.freeze({ ressourcen: true, zusatzUris: VERTRAG.veroeffentlichte_widget_uris });

const PROFILE = Object.freeze([
  { id: "http-legacy", messen: () => legacySnapshotPglite({}, MIT_RESSOURCEN) },
  { id: "http-legacy-consult", messen: () => legacySnapshotPglite(CONSULT_ON, MIT_RESSOURCEN) },
  { id: "http-legacy-ui", ui: true, messen: () => legacySnapshotPglite(UI_ON, MIT_RESSOURCEN) },
  { id: "http-token", messen: () => tokenSnapshotPglite({}, MIT_RESSOURCEN) },
  { id: "http-oauth", messen: () => oauthSnapshotPglite({ subject: OAUTH_SUBJECT, ...MIT_RESSOURCEN }) },
  {
    id: "http-oauth-consult",
    messen: () => oauthSnapshotPglite({ subject: OAUTH_SUBJECT, env: CONSULT_ON, ...MIT_RESSOURCEN }),
  },
  {
    id: "http-oauth-consult-ui",
    ui: true,
    messen: () => oauthSnapshotPglite({ subject: OAUTH_SUBJECT, env: { ...CONSULT_ON, ...UI_ON }, ...MIT_RESSOURCEN }),
  },
  { id: "http-oauth-ui", ui: true, messen: () => oauthSnapshotPglite({ subject: OAUTH_SUBJECT, env: UI_ON, ...MIT_RESSOURCEN }) },
  { id: "http-oauth-ohne-mandant", messen: () => oauthSnapshotPglite({ subject: NO_TENANT_SUBJECT, ...MIT_RESSOURCEN }) },
  {
    id: "http-oauth-ohne-mandant-ui",
    ui: true,
    messen: () => oauthSnapshotPglite({ subject: NO_TENANT_SUBJECT, env: UI_ON, ...MIT_RESSOURCEN }),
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

test("Kompatibilitaetsvertrag D1: Gesamtstand aller Profile ist pfad-konsistent und gleich dem Vertrag", () => {
  const fehlend = PROFILE.map((profil) => profil.id).filter((id) => !gemessen[id]);
  assert.deepEqual(fehlend, [], "Profile ohne Messung (deren D1-Fall ist vorher gescheitert)");
  const ist = standAusDraht(gemessen);
  if (standSha256(ist) === standSha256(VERTRAG)) return;
  assert.fail(vertragsMeldung(klassifiziere(VERTRAG, ist), schreibeIstStand("gesamt", ist)));
});

test("Kompatibilitaetsvertrag: get_agent_status liefert statusLine und portalUrl als Pflichtfelder der Ausgabe", () => {
  for (const [profilId, draht] of Object.entries(gemessen)) {
    const werkzeug = draht.tools.find((tool) => tool.name === "get_agent_status");
    if (!werkzeug) continue;
    const ausgabe = werkzeug.outputSchema;
    for (const feldname of ["statusLine", "portalUrl"]) {
      assert.ok(ausgabe.required.includes(feldname), `${profilId}: get_agent_status muss ${feldname} in der Ausgabe als Pflichtfeld fuehren`);
      assert.equal(ausgabe.properties[feldname]?.type, "string", `${profilId}: ${feldname} ist ein Text`);
    }
  }
  const vertrag = VERTRAG.werkzeuge.get_agent_status.ausgabe;
  assert.ok(vertrag.required.includes("statusLine"), "der Vertrag nennt statusLine als Pflichtfeld von get_agent_status");
  assert.ok(vertrag.required.includes("portalUrl"), "der Vertrag nennt portalUrl als Pflichtfeld von get_agent_status");
});

test("Kompatibilitaetsvertrag: get_agent_number und get_agent_status liefern den Satz zur Nummer als numberStatusText", () => {
  for (const werkzeugName of ["get_agent_number", "get_agent_status"]) {
    for (const [profilId, draht] of Object.entries(gemessen)) {
      const werkzeug = draht.tools.find((tool) => tool.name === werkzeugName);
      if (!werkzeug) continue;
      const eigenschaften = werkzeug.outputSchema.properties;
      assert.equal(eigenschaften.numberStatusText?.type, "string", `${profilId}: ${werkzeugName} fuehrt numberStatusText als Text in der Ausgabe`);
    }
    const vertrag = VERTRAG.werkzeuge[werkzeugName].ausgabe;
    assert.equal(vertrag.properties.numberStatusText?.type, "string", `der Vertrag nennt numberStatusText in der Ausgabe von ${werkzeugName}`);
  }
});

const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");

function fremdeBytes(profilId, draht, geschuetzt) {
  const gelesen = geschuetzt.filter((uri) => draht.inhalte[uri] !== undefined);
  const abweichend = gelesen.filter((uri) => sha256Hex(draht.inhalte[uri]) !== widgetUriTeile(uri)?.kennung);
  return abweichend.map((uri) => `${profilId}: ${uri} liefert andere Bytes als ihre Kennung`);
}

test("Kompatibilitaetsvertrag D2: veroeffentlichte und referenzierte Widget-URIs sind auf jedem UI-Profil lesbar", () => {
  const befunde = [];
  for (const profil of PROFILE.filter((profil) => profil.ui)) {
    const draht = gemessen[profil.id];
    assert.ok(draht, `${profil.id} nicht gemessen (D1-Fall gescheitert)`);
    const referenziert = draht.tools.map(widgetUri).filter(Boolean);
    const gelistet = draht.resources.map((eintrag) => eintrag.uri);
    for (const uri of fehlendeVeroeffentlichteUris(VERTRAG.veroeffentlichte_widget_uris, draht.lesbar)) {
      befunde.push(`${profil.id}: veroeffentlichte URI nicht lesbar: ${uri}`);
    }
    befunde.push(...fremdeBytes(profil.id, draht, VERTRAG.veroeffentlichte_widget_uris));
    befunde.push(...drahtAdressenBefunde(VERTRAG, profil.id, draht));
    for (const uri of fehlendeVeroeffentlichteUris([...referenziert, ...gelistet], draht.lesbar)) {
      befunde.push(`${profil.id}: referenzierte oder gelistete URI nicht lesbar: ${uri}`);
    }
  }
  assert.deepEqual(befunde, [], `Abschnitt "Widget-URIs nach der Veroeffentlichung": ${RUNBOOK_DATEI}#${RUNBOOK_ANKER.widget}`);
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

function objektKnoten(gerippe, pfad) {
  if (!gerippe || typeof gerippe !== "object") return [];
  const eigener = gerippe.properties ? [{ pfad, knoten: gerippe }] : [];
  const kinder = Object.entries(gerippe.properties ?? {}).flatMap(([name, teil]) => objektKnoten(teil, [...pfad, "properties", name]));
  return [...eigener, ...kinder, ...objektKnoten(gerippe.items, [...pfad, "items"])];
}

test("Kompatibilitaetsvertrag U1: neue optionale Ausgabe-Eigenschaft auf jeder Objektebene des Vertrags richtig eingestuft", () => {
  const abweichend = [];
  let verschachteltGeschlossen = 0;
  for (const [name, merkmale] of Object.entries(VERTRAG.werkzeuge)) {
    const alt = { profile: {}, werkzeuge: { [name]: merkmale } };
    for (const { pfad, knoten } of objektKnoten(merkmale.ausgabe, [])) {
      const offen = knoten.additionalProperties === undefined || knoten.additionalProperties === true;
      if (!offen && pfad.length > 0) verschachteltGeschlossen += 1;
      const neu = abgeleitet(alt, [setze(["werkzeuge", name, "ausgabe", ...pfad, "properties", "neu_probe"], { type: "string" })]);
      const arten = klassifiziere(alt, neu).map((eintrag) => eintrag.art);
      const soll = offen ? "additiv" : "bruch";
      if (kanonisch(arten) !== kanonisch([soll])) abweichend.push(`${name} ${pfad.join(".") || "(Wurzel)"}: ${arten} statt ${soll}`);
    }
  }
  assert.deepEqual(abweichend, []);
  assert.ok(verschachteltGeschlossen > 0, "der Vertrag hat kein verschachteltes Objekt mit additionalProperties:false - Test waere leer");
});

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

test("Kompatibilitaetsvertrag U1: kanonische Form ist unabhaengig von der Schluesselreihenfolge", () => {
  const vorwaerts = { eins: 1, liste: ["x", { zwei: "b", drei: "c" }] };
  const rueckwaerts = { liste: ["x", { drei: "c", zwei: "b" }], eins: 1 };
  assert.equal(kanonisch(vorwaerts), kanonisch(rueckwaerts));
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

function committeteVertraege(repo = ROOT) {
  const basis = masterBasis(repo);
  const log = gitIn(repo, ["log", "--first-parent", "--format=%H", "--diff-filter=AM", basis, "--", `:/${VERTRAG_RELATIV}`]);
  const commits = log.split("\n").filter(Boolean);
  return commits.map((commit) => ({ commit, vertrag: JSON.parse(gitIn(repo, ["show", `${commit}:${VERTRAG_RELATIV}`])) }));
}

const fruehereVertraegeAus = (repo = ROOT) => committeteVertraege(repo).map(({ commit, vertrag }) => ({ quelle: commit, vertrag }));

function echteHistorie(repo = ROOT, vertrag = VERTRAG) {
  const committet = committeteVertraege(repo);
  const staende = new Map([[standSha256(vertrag), vertrag]]);
  for (const { vertrag: frueher } of committet) {
    const hash = standSha256(frueher);
    if (!staende.has(hash)) staende.set(hash, frueher);
  }
  return {
    standZu: (hash) => staende.get(hash),
    fruehereKetten: committet.map(({ commit, vertrag: frueher }) => ({ quelle: commit, aenderungen: frueher.aenderungen ?? [] })),
  };
}
const standAus =
  (...staende) =>
  (hash) =>
    staende.find((stand) => standSha256(stand) === hash);
const synthetisch = (staende, fruehereKetten = []) => ({ standZu: standAus(...staende), fruehereKetten });

const ERSTFASSUNG = {
  datum: "2026-01-01",
  art: "erstfassung",
  begruendung: "Synthetische Erstfassung fuer die Positiv-Kontrollen der Kettenpruefung.",
  stand_sha256: standSha256(BASIS),
};
const SYNTHETISCHER_VERTRAG = { ...BASIS, veroeffentlichte_widget_uris: [], aenderungen: [ERSTFASSUNG] };

test("Kompatibilitaetsvertrag U2: die committete Vertragsdatei hat eine gueltige Kette", () => {
  assert.deepEqual(pruefeKette(VERTRAG, echteHistorie()), []);
});

test("Kompatibilitaetsvertrag U2: synthetische Kette ist gueltig (Gegenprobe der Kontrollen)", () => {
  assert.deepEqual(pruefeKette(SYNTHETISCHER_VERTRAG, synthetisch([BASIS])), []);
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
    const befunde = pruefeKette(abgeleitet(SYNTHETISCHER_VERTRAG, operationen), synthetisch([BASIS]));
    assert.ok(befunde.some((zeile) => muster.test(zeile)), `kein Befund ${muster}: ${JSON.stringify(befunde)}`);
  });
}

const STAND_BRUCH = abgeleitet(BASIS, [entferne([...A_EIN, "properties", "notiz"])]);
const STAND_ADDITIV = abgeleitet(BASIS, [setze([...A_EIN, "properties", "extra"], { type: "string" })]);
function vertragMitZweitemEintrag(stand, art) {
  const eintrag = { ...ERSTFASSUNG, art, stand_sha256: standSha256(stand) };
  return { ...stand, veroeffentlichte_widget_uris: [], aenderungen: [ERSTFASSUNG, eintrag] };
}

const ART_KONTROLLEN = [
  ["Bruch als additiv eingetragen", STAND_BRUCH, "additiv", /art "additiv", die Klassifikation ergibt "bruch"/],
  ["Additives als bruch eingetragen", STAND_ADDITIV, "bruch", /art "bruch", die Klassifikation ergibt "additiv"/],
];

for (const [name, stand, art, muster] of ART_KONTROLLEN) {
  test(`Kompatibilitaetsvertrag U2: Kontrolle ${name} liefert einen Befund`, () => {
    const befunde = pruefeKette(vertragMitZweitemEintrag(stand, art), synthetisch([BASIS, stand]));
    assert.ok(befunde.some((zeile) => muster.test(zeile)), `kein Befund ${muster}: ${JSON.stringify(befunde)}`);
  });
}

test("Kompatibilitaetsvertrag U2: art passend zur Klassifikation ist gueltig (Gegenprobe)", () => {
  assert.deepEqual(pruefeKette(vertragMitZweitemEintrag(STAND_BRUCH, "bruch"), synthetisch([BASIS, STAND_BRUCH])), []);
  assert.deepEqual(pruefeKette(vertragMitZweitemEintrag(STAND_ADDITIV, "additiv"), synthetisch([BASIS, STAND_ADDITIV])), []);
});

test("Kompatibilitaetsvertrag U2: Kontrolle Vorgaengerstand nicht auffindbar liefert einen Befund", () => {
  const befunde = pruefeKette(vertragMitZweitemEintrag(STAND_BRUCH, "bruch"), synthetisch([STAND_BRUCH]));
  assert.ok(befunde.some((zeile) => /nicht auffindbar/.test(zeile)), JSON.stringify(befunde));
});

const COMMITTETE_ERSTFASSUNG = Object.freeze([{ quelle: "synthetischer-commit", aenderungen: [ERSTFASSUNG] }]);
const alsVertrag = (stand, aenderungen) => ({ ...stand, veroeffentlichte_widget_uris: [], aenderungen });
const NEUE_ERSTFASSUNG = {
  datum: "2026-02-02",
  art: "erstfassung",
  begruendung: "Neue Erstfassung, die die bisherige Kette samt allen Eintraegen ersetzt.",
  stand_sha256: standSha256(STAND_BRUCH),
};
const ANHAENGE_KONTROLLEN = [
  ["Bruch mit ueberschriebenem Hash der Erstfassung", [{ ...ERSTFASSUNG, stand_sha256: standSha256(STAND_BRUCH) }]],
  ["Kette durch eine neue Erstfassung ersetzt", [NEUE_ERSTFASSUNG]],
];

for (const [name, aenderungen] of ANHAENGE_KONTROLLEN) {
  test(`Kompatibilitaetsvertrag U2: Kontrolle ${name} liefert einen Befund`, () => {
    const vertrag = alsVertrag(STAND_BRUCH, aenderungen);
    const befunde = pruefeKette(vertrag, synthetisch([BASIS, STAND_BRUCH], COMMITTETE_ERSTFASSUNG));
    assert.ok(befunde.some((zeile) => /nie aendern, nur anhaengen/.test(zeile)), JSON.stringify(befunde));
    assert.deepEqual(pruefeKette(vertrag, synthetisch([BASIS, STAND_BRUCH])), [], "Gegenprobe ohne Historie");
  });
}

test("Kompatibilitaetsvertrag U2: Kontrolle Kette gekuerzt liefert einen Befund", () => {
  const committet = [{ quelle: "synthetischer-commit", aenderungen: vertragMitZweitemEintrag(STAND_BRUCH, "bruch").aenderungen }];
  const befunde = pruefeKette(SYNTHETISCHER_VERTRAG, synthetisch([BASIS, STAND_BRUCH], committet));
  assert.ok(befunde.some((zeile) => /nie entfernen/.test(zeile)), JSON.stringify(befunde));
});

test("Kompatibilitaetsvertrag U2: angehaengter Eintrag nach committeter Erstfassung ist gueltig (Gegenprobe)", () => {
  const vertrag = vertragMitZweitemEintrag(STAND_BRUCH, "bruch");
  assert.deepEqual(pruefeKette(vertrag, synthetisch([BASIS, STAND_BRUCH], COMMITTETE_ERSTFASSUNG)), []);
});

test("Kompatibilitaetsvertrag U3: eine veroeffentlichte, nicht lesbare URI ist ein Befund", () => {
  const alt = "ui://probe/alt/v1.html";
  assert.deepEqual(fehlendeVeroeffentlichteUris([WIDGET_A, alt], [WIDGET_A]), [alt]);
  assert.deepEqual(fehlendeVeroeffentlichteUris([WIDGET_A], [WIDGET_A]), []);
});

const einZeichenAnders = (kennung) => `${kennung.slice(0, -1)}${kennung.endsWith("0") ? "1" : "0"}`;

test("Kompatibilitaetsvertrag U3: fremde Bytes unter einer gelisteten Adresse oder eine Adresse ohne Kennung sind ein Befund", () => {
  const kennung = sha256Hex(widgetHtml(WIDGET_CALL));
  const aktuell = `ui://hermes/${WIDGET_CALL}/${kennung}.html`;
  const andereKennung = `ui://hermes/${WIDGET_CALL}/${einZeichenAnders(kennung)}.html`;
  const ohneKennung = `ui://hermes/${WIDGET_CALL}/ohne-kennung.html`;
  const falsch = { inhalte: { [aktuell]: "manipuliert", [andereKennung]: widgetHtml(WIDGET_CALL), [ohneKennung]: widgetHtml(WIDGET_CALL) } };
  const gelistet = [aktuell, andereKennung, ohneKennung];
  const erwartet = gelistet.map((uri) => `probe: ${uri} liefert andere Bytes als ihre Kennung`);
  assert.deepEqual(fremdeBytes("probe", falsch, gelistet), erwartet);
  assert.deepEqual(fremdeBytes("probe", { inhalte: { [aktuell]: widgetHtml(WIDGET_CALL) } }, [aktuell]), []);
});

const FREMDER_HASH = sha256Hex("kein Stand der Kette");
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

function nachVeroeffentlichung(stand, geschuetzt = [], marke = MARKE_BASIS) {
  const art = klassifiziere(BASIS, stand).some((eintrag) => eintrag.art === "bruch") ? "bruch" : "additiv";
  return { ...vertragMitZweitemEintrag(stand, art), veroeffentlichte_widget_uris: geschuetzt, veroeffentlichung: marke };
}

test("Kompatibilitaetsvertrag U4: die committete Vertragsdatei schuetzt nur URIs des veroeffentlichten Stands", () => {
  const befunde = geschuetzteUriBefunde(VERTRAG, { standZu: echteHistorie().standZu });
  assert.deepEqual(befunde, [], `Abschnitt "Widget-URIs nach der Veroeffentlichung": ${RUNBOOK_DATEI}#${RUNBOOK_ANKER.widget}`);
});

const geschuetztUnter = (vertrag, stand) => geschuetzteUriBefunde(vertrag, { standZu: standAus(BASIS, stand) });
const MARKE_WIDGET_NEU = Object.freeze({ datum: "2026-01-03", stand_sha256: standSha256(STAND_WIDGET_NEU) });

const URI_KONTROLLEN = [
  ["URI geschuetzt, obwohl nichts veroeffentlicht ist", nachVeroeffentlichung(STAND_WIDGET_NEU, [WIDGET_A], null)],
  ["verdraengte URI nach vorgerueckter Marke weiter geschuetzt", nachVeroeffentlichung(STAND_WIDGET_NEU, [WIDGET_A], MARKE_WIDGET_NEU)],
  ["neue, noch nicht veroeffentlichte URI geschuetzt", nachVeroeffentlichung(STAND_WIDGET_NEU, [WIDGET_A, WIDGET_A2])],
];

for (const [name, vertrag] of URI_KONTROLLEN) {
  test(`Kompatibilitaetsvertrag U4: Kontrolle ${name} liefert einen Befund`, () => {
    const befunde = geschuetztUnter(vertrag, STAND_WIDGET_NEU);
    assert.ok(befunde.some((zeile) => /keine URI des veroeffentlichten Stands/.test(zeile)), befunde.join("\n"));
  });
}

test("Kompatibilitaetsvertrag U4: verdraengte URI des veroeffentlichten Stands ist geschuetzt (Gegenprobe)", () => {
  assert.deepEqual(geschuetztUnter(nachVeroeffentlichung(STAND_WIDGET_NEU, [WIDGET_A]), STAND_WIDGET_NEU), []);
  assert.deepEqual(geschuetztUnter(nachVeroeffentlichung(STAND_WIDGET_NEU, [], MARKE_WIDGET_NEU), STAND_WIDGET_NEU), []);
});

test("Kompatibilitaetsvertrag U5: die committete Vertragsdatei verletzt die Veroeffentlichungs-Sperre nicht", () => {
  const befunde = veroeffentlichungsBefunde(VERTRAG, { standZu: echteHistorie().standZu, fruehereVertraege: fruehereVertraegeAus() });
  assert.deepEqual(befunde, [], `Sperre nach der Veroeffentlichung: ${RUNBOOK_DATEI}#${RUNBOOK_ANKER.sperre}`);
});

const sperre = (vertrag, stand, fruehereVertraege = []) =>
  veroeffentlichungsBefunde(vertrag, { standZu: standAus(BASIS, stand), fruehereVertraege });
const GESPERRT_WERKZEUG = /gesperrt nach der Veroeffentlichung.*Werkzeug entfernt oder umbenannt/;

const SPERR_KONTROLLEN = [
  ["entfernte Eingabe-Eigenschaft", nachVeroeffentlichung(STAND_BRUCH), STAND_BRUCH, /gesperrt nach der Veroeffentlichung/],
  ["entferntes Werkzeug", nachVeroeffentlichung(STAND_OHNE_B), STAND_OHNE_B, GESPERRT_WERKZEUG],
  [
    "umbenanntes Werkzeug ohne Pflichtfeld, alte Widget-URI geschuetzt",
    nachVeroeffentlichung(STAND_UMBENANNT, [WIDGET_A]),
    STAND_UMBENANNT,
    GESPERRT_WERKZEUG,
  ],
  ["Widget-URI ohne geschuetzte alte URI", nachVeroeffentlichung(STAND_WIDGET_NEU), STAND_WIDGET_NEU, /Widget-URI/],
  [
    "Widget-Versionssprung mit geschuetzter alter URI",
    nachVeroeffentlichung(STAND_WIDGET_NEU, [WIDGET_A]),
    STAND_WIDGET_NEU,
    /gesperrt nach der Veroeffentlichung.*Widget-URI/,
  ],
  [
    "Marke auf einem Stand ausserhalb der Kette",
    nachVeroeffentlichung(STAND_ADDITIV, [], { datum: "2026-01-02", stand_sha256: FREMDER_HASH }),
    STAND_ADDITIV,
    /kein Stand der Aenderungskette/,
  ],
];

for (const [name, vertrag, stand, muster] of SPERR_KONTROLLEN) {
  test(`Kompatibilitaetsvertrag U5: Kontrolle ${name} liefert einen Befund`, () => {
    const befunde = sperre(vertrag, stand);
    assert.ok(befunde.some((zeile) => muster.test(zeile)), befunde.join("\n"));
  });
}

const ERLAUBT_NACH_VEROEFFENTLICHUNG = [["neue optionale Eigenschaft", STAND_ADDITIV, []]];

for (const [name, stand, geschuetzt] of ERLAUBT_NACH_VEROEFFENTLICHUNG) {
  test(`Kompatibilitaetsvertrag U5: ${name} ist nach der Veroeffentlichung erlaubt (Gegenprobe)`, () => {
    assert.deepEqual(sperre(nachVeroeffentlichung(stand, geschuetzt), stand), []);
  });
}

test("Kompatibilitaetsvertrag U5: Kontrolle Marke zurueckgesetzt oder entfernt liefert einen Befund", () => {
  const spaeter = [{ quelle: "synthetischer-commit", vertrag: { veroeffentlichung: { datum: "2026-01-03", stand_sha256: standSha256(STAND_ADDITIV) } } }];
  const zurueck = sperre(nachVeroeffentlichung(STAND_ADDITIV), STAND_ADDITIV, spaeter);
  assert.ok(zurueck.some((zeile) => zeile.includes("aelteren Stand")), zurueck.join("\n"));
  const entfernt = sperre(nachVeroeffentlichung(STAND_ADDITIV, [], null), STAND_ADDITIV, spaeter);
  assert.ok(entfernt.some((zeile) => zeile.includes("entfernt")), entfernt.join("\n"));
});

const markeAuf = (stand) => ({ datum: "2026-01-03", stand_sha256: standSha256(stand) });
const commitUnterBasis = (stand, geschuetzt = []) => ({ quelle: "vorlauf-commit", vertrag: nachVeroeffentlichung(stand, geschuetzt) });
const BASIS_VEROEFFENTLICHT = Object.freeze({ quelle: "basis-commit", vertrag: { ...SYNTHETISCHER_VERTRAG, veroeffentlichung: MARKE_BASIS } });
const vorgerueckt = (stand) => nachVeroeffentlichung(stand, [], markeAuf(stand));
const OHNE_VORLAUF = /war nie unter der bisherigen Marke committet/;

const VORLAUF_KONTROLLEN = [
  ["Marke ohne Vorlauf-Commit vorgerueckt", STAND_ADDITIV, [BASIS_VEROEFFENTLICHT]],
  ["Marke auf einen Bruch vorgerueckt (Vorlauf unter der alten Marke gesperrt)", STAND_BRUCH, [commitUnterBasis(STAND_BRUCH), BASIS_VEROEFFENTLICHT]],
  ["Marke auf einen Widget-Sprung ohne geschuetzte alte URI vorgerueckt", STAND_WIDGET_NEU, [commitUnterBasis(STAND_WIDGET_NEU), BASIS_VEROEFFENTLICHT]],
  [
    "Marke auf einen Widget-Sprung mit geschuetzter alter URI vorgerueckt (Vorlauf gesperrt)",
    STAND_WIDGET_NEU,
    [commitUnterBasis(STAND_WIDGET_NEU, [WIDGET_A]), BASIS_VEROEFFENTLICHT],
  ],
];

for (const [name, stand, historie] of VORLAUF_KONTROLLEN) {
  test(`Kompatibilitaetsvertrag U5: Kontrolle ${name} liefert einen Befund`, () => {
    const befunde = sperre(vorgerueckt(stand), stand, historie);
    assert.ok(befunde.some((zeile) => OHNE_VORLAUF.test(zeile)), befunde.join("\n"));
  });
}

test("Kompatibilitaetsvertrag U5: Marke nach sperrfreiem Vorlauf vorgerueckt ist gueltig (Gegenprobe)", () => {
  const additiv = [commitUnterBasis(STAND_ADDITIV), BASIS_VEROEFFENTLICHT];
  assert.deepEqual(sperre(vorgerueckt(STAND_ADDITIV), STAND_ADDITIV, additiv), []);
});

test("Kompatibilitaetsvertrag U5: die bisherige Marke haengt nicht an der Reihenfolge der fruehereVertraege", () => {
  const zweiterStand = abgeleitet(STAND_ADDITIV, [setze([...A_EIN, "properties", "zweites_extra"], { type: "string" })]);
  const eintraege = [STAND_ADDITIV, zweiterStand].map((stand) => ({ ...ERSTFASSUNG, art: "additiv", stand_sha256: standSha256(stand) }));
  const vertragAuf = (stand, marke) => ({ ...stand, veroeffentlichte_widget_uris: [], aenderungen: [ERSTFASSUNG, ...eintraege], veroeffentlichung: marke });
  const aufsteigend = [
    BASIS_VEROEFFENTLICHT,
    { quelle: "erste-vorrueckung", vertrag: vertragAuf(STAND_ADDITIV, markeAuf(STAND_ADDITIV)) },
    { quelle: "vorlauf-commit", vertrag: vertragAuf(zweiterStand, markeAuf(STAND_ADDITIV)) },
  ];
  const befundeBei = (fruehereVertraege) =>
    veroeffentlichungsBefunde(vertragAuf(zweiterStand, markeAuf(zweiterStand)), {
      standZu: standAus(BASIS, STAND_ADDITIV, zweiterStand),
      fruehereVertraege,
    });
  const absteigend = befundeBei([...aufsteigend].reverse());
  assert.deepEqual(absteigend, [], absteigend.join("\n"));
  assert.deepEqual(befundeBei(aufsteigend), absteigend);
});

const HERMES_WIDGETS = Object.freeze(["agent-status", "call", "calls", "my-number"]);
const adresseMitKennung = (widgetId, inhalt) => `ui://hermes/${widgetId}/${sha256Hex(inhalt)}.html`;
const adresseImVertrag = (widgetId) => `ui://hermes/${widgetId}/{kennung}.html`;
const ADRESSE_IM_VERTRAG = /^ui:\/\/hermes\/[a-z0-9-]+\/\{kennung\}\.html$/;
const CALL_ALT = adresseMitKennung(WIDGET_CALL, "call wie veroeffentlicht");
const CALL_NEU = adresseMitKennung(WIDGET_CALL, "call nach einer Aenderung");
const CALL_OHNE_KENNUNG = `ui://hermes/${WIDGET_CALL}/v68.html`;

function drahtMitCall(...callAdressen) {
  const [werkzeugA, werkzeugB] = FIXTURE_DRAHT.probe.tools;
  const mitWidget = { ...werkzeugA, _meta: { ui: { resourceUri: callAdressen[0] } } };
  const resources = callAdressen.map((uri) => ({ uri, mimeType: WIDGET_MIME }));
  return { probe: { tools: [mitWidget, werkzeugB], resources } };
}

test("Kompatibilitaetsvertrag U1: der Stand schreibt eine Widget-Adresse mit Kennung als {kennung}", () => {
  const profil = standAusDraht(drahtMitCall(CALL_ALT)).profile.probe;
  assert.equal(profil.widgets.werkzeug_a, adresseImVertrag(WIDGET_CALL));
  assert.deepEqual(profil.ressourcen, [{ uri: adresseImVertrag(WIDGET_CALL), mimeType: WIDGET_MIME }]);
});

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

test("Kompatibilitaetsvertrag D1: die Profile im Vertrag nennen jede Widget-Adresse als ui://hermes/<widget>/{kennung}.html", () => {
  const adressen = Object.values(VERTRAG.profile).flatMap((profil) => [
    ...Object.values(profil.widgets ?? {}),
    ...(profil.ressourcen ?? []).map((eintrag) => eintrag.uri),
  ]);
  assert.ok(adressen.length > 0, "der Vertrag nennt Widget-Adressen");
  assert.deepEqual(adressen.filter((uri) => !ADRESSE_IM_VERTRAG.test(uri)), [], "Widget-Adressen ohne {kennung} im Vertrag");
});

const STAND_VIER_WIDGETS = abgeleitet(BASIS, [
  setze([...PROFIL_P, "widgets", "werkzeug_a"], adresseImVertrag(WIDGET_CALL)),
  setze([...PROFIL_P, "ressourcen"], HERMES_WIDGETS.map((widgetId) => ({ uri: adresseImVertrag(widgetId), mimeType: WIDGET_MIME }))),
]);
const VIER_ADRESSEN = Object.freeze(HERMES_WIDGETS.map((widgetId) => (widgetId === WIDGET_CALL ? CALL_ALT : adresseMitKennung(widgetId, `${widgetId} wie veroeffentlicht`))));
const DREI_OHNE_CALL = VIER_ADRESSEN.filter((uri) => uri !== CALL_ALT);
const MARKE_M = Object.freeze({ datum: "2026-01-03", stand_sha256: standSha256(STAND_VIER_WIDGETS) });
const MARKE_M_SPAETER = Object.freeze({ ...MARKE_M, datum: "2026-01-04" });
const vierUnter = (liste, marke) => nachVeroeffentlichung(STAND_VIER_WIDGETS, liste, marke);
const fassung = (quelle, liste, marke) => ({ quelle, vertrag: vierUnter(liste, marke) });
const geschuetztVier = (vertrag) => geschuetzteUriBefunde(vertrag, { standZu: standAus(BASIS, STAND_VIER_WIDGETS) });
const sperreVier = (vertrag, fruehereVertraege) =>
  veroeffentlichungsBefunde(vertrag, { standZu: standAus(BASIS, STAND_VIER_WIDGETS), fruehereVertraege });

test("Kompatibilitaetsvertrag U4: veroeffentlichter Stand mit vier Widgets und vier passenden Adressen ist gueltig (Gegenprobe)", () => {
  assert.deepEqual(geschuetztVier(vierUnter(VIER_ADRESSEN, MARKE_M)), []);
});

test("Kompatibilitaetsvertrag U4: Kontrolle Widget des veroeffentlichten Stands ohne gelistete Adresse liefert einen Befund", () => {
  const ohneCalls = VIER_ADRESSEN.filter((uri) => !uri.startsWith("ui://hermes/calls/"));
  const befunde = geschuetztVier(vierUnter(ohneCalls, MARKE_M));
  assert.equal(befunde.length, 1, befunde.join("\n"));
  assert.ok(befunde[0].includes("calls"), befunde[0]);
  assert.ok(befunde[0].includes(`#${RUNBOOK_ANKER.widget}`), befunde[0]);
});

test("Kompatibilitaetsvertrag U4: Kontrolle gelistete Adresse ohne Kennung liefert keine URI des Stands und ein Widget ohne Adresse", () => {
  const befunde = geschuetztVier(vierUnter([...DREI_OHNE_CALL, CALL_OHNE_KENNUNG], MARKE_M));
  assert.ok(befunde.some((zeile) => zeile.includes(CALL_OHNE_KENNUNG) && zeile.includes("keine URI des veroeffentlichten Stands")), befunde.join("\n"));
  assert.ok(befunde.some((zeile) => zeile.includes(`Widget ${WIDGET_CALL} `) && zeile.includes(`#${RUNBOOK_ANKER.widget}`)), befunde.join("\n"));
});

test("Kompatibilitaetsvertrag U5: Kontrolle Adresse unter derselben Marke ersetzt liefert einen Befund", () => {
  const frueher = [fassung("fassung-unter-m", VIER_ADRESSEN, MARKE_M)];
  const befunde = sperreVier(vierUnter([...DREI_OHNE_CALL, CALL_NEU], MARKE_M), frueher);
  assert.equal(befunde.length, 1, `genau die ersetzte Adresse ist ein Befund: ${befunde.join("\n")}`);
  for (const teil of [CALL_ALT, "fassung-unter-m", `#${RUNBOOK_ANKER.widget}`]) assert.ok(befunde[0].includes(teil), befunde[0]);
});

test("Kompatibilitaetsvertrag U5: Kontrolle je fehlender Adresse genau ein Befund, auch wenn drei fruehere Fassungen sie listen", () => {
  const frueher = ["fassung-1", "fassung-2", "fassung-3"].map((quelle) => fassung(quelle, VIER_ADRESSEN, MARKE_M));
  const einzeln = sperreVier(vierUnter([...DREI_OHNE_CALL, CALL_NEU], MARKE_M), frueher);
  assert.equal(einzeln.length, 1, einzeln.join("\n"));
  assert.ok(einzeln[0].includes(CALL_ALT), einzeln[0]);
  const [ersteAndere, ...uebrige] = DREI_OHNE_CALL;
  const zweiFehlen = sperreVier(vierUnter([...uebrige, CALL_NEU], MARKE_M), frueher);
  assert.equal(zweiFehlen.length, 2, zweiFehlen.join("\n"));
  for (const uri of [CALL_ALT, ersteAndere]) assert.ok(zweiFehlen.some((zeile) => zeile.includes(uri)), zweiFehlen.join("\n"));
});

test("Kompatibilitaetsvertrag U5: Kontrolle eine Adresse, die nur eine von drei frueheren Fassungen listet, nennt diese Fassung", () => {
  const frueher = [
    fassung("fassung-1", VIER_ADRESSEN, MARKE_M),
    fassung("fassung-2-neue-adresse-dazu", [...VIER_ADRESSEN, CALL_NEU], MARKE_M),
    fassung("fassung-3", VIER_ADRESSEN, MARKE_M),
  ];
  const befunde = sperreVier(vierUnter(VIER_ADRESSEN, MARKE_M), frueher);
  assert.equal(befunde.length, 1, befunde.join("\n"));
  for (const teil of [CALL_NEU, "fassung-2-neue-adresse-dazu"]) assert.ok(befunde[0].includes(teil), befunde[0]);
});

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
  test(`Kompatibilitaetsvertrag U5: Kontrolle ${name} bleibt gesperrt, obwohl die Liste alle vier Widgets nennt`, () => {
    const stand = abgeleitet(STAND_VIER_WIDGETS, operationen);
    const vertrag = vierUnter(VIER_ADRESSEN, MARKE_M);
    const eintrag = { ...ERSTFASSUNG, art: "bruch", stand_sha256: standSha256(stand) };
    const geaendert = { ...vertrag, ...stand, aenderungen: [...vertrag.aenderungen, eintrag] };
    const befunde = sperreVier(geaendert, [fassung("fassung-unter-m", VIER_ADRESSEN, MARKE_M)]);
    assert.equal(befunde.length, 1, `der Bruch am veroeffentlichten Widget muss gesperrt sein: ${befunde.join("\n")}`);
    assert.ok(befunde[0].startsWith("gesperrt nach der Veroeffentlichung") && befunde[0].includes(merkmal), befunde[0]);
  });
}

test("Kompatibilitaetsvertrag U5: neue Adresse unter derselben Marke dazu ist gueltig (Gegenprobe)", () => {
  const frueher = [fassung("fassung-unter-m", VIER_ADRESSEN, MARKE_M)];
  assert.deepEqual(sperreVier(vierUnter([...VIER_ADRESSEN, CALL_NEU], MARKE_M), frueher), []);
});

const VORRUECKEN_GLEICHER_STAND = [
  [
    "Marke per datum vorgerueckt und Adresse getauscht in einer Fassung",
    [fassung("fassung-unter-m", VIER_ADRESSEN, MARKE_M)],
    vierUnter([...DREI_OHNE_CALL, CALL_NEU], MARKE_M_SPAETER),
  ],
  [
    "Marke per datum vorgerueckt ohne Fassung desselben Stands unter der bisherigen Marke",
    [{ quelle: "nur-die-marke", vertrag: { veroeffentlichung: MARKE_M } }],
    vierUnter(VIER_ADRESSEN, MARKE_M_SPAETER),
  ],
];

for (const [name, fruehereVertraege, vertrag] of VORRUECKEN_GLEICHER_STAND) {
  test(`Kompatibilitaetsvertrag U5: Kontrolle ${name} liefert einen Befund`, () => {
    const befunde = sperreVier(vertrag, fruehereVertraege);
    assert.ok(befunde.some((zeile) => OHNE_VORLAUF.test(zeile)), befunde.join("\n"));
  });
}

test("Kompatibilitaetsvertrag U5: Kontrolle gleicher Stand mit frueherem datum als die bisherige Marke liefert einen Befund", () => {
  const frueher = [fassung("spaetere-marke", VIER_ADRESSEN, MARKE_M_SPAETER)];
  const befunde = sperreVier(vierUnter(VIER_ADRESSEN, MARKE_M), frueher);
  assert.ok(befunde.some((zeile) => zeile.includes("spaetere-marke") && zeile.includes("nur vorwaerts")), befunde.join("\n"));
});

test("Kompatibilitaetsvertrag U5: rechtmaessiger Weg nach einer Widget-Aenderung ist gueltig (Gegenprobe)", () => {
  const frueher = [
    fassung("fassung-1", VIER_ADRESSEN, MARKE_M),
    fassung("fassung-2-neue-adresse-dazu", [...VIER_ADRESSEN, CALL_NEU], MARKE_M),
  ];
  const befunde = sperreVier(vierUnter([...DREI_OHNE_CALL, CALL_NEU], MARKE_M_SPAETER), frueher);
  assert.deepEqual(befunde, [], befunde.join("\n"));
});

const NACH_VORGERUECKTER_MARKE = Object.freeze([
  fassung("fassung-1", VIER_ADRESSEN, MARKE_M),
  fassung("fassung-2-neue-adresse-dazu", [...VIER_ADRESSEN, CALL_NEU], MARKE_M),
  fassung("fassung-3-marke-vorgerueckt", [...DREI_OHNE_CALL, CALL_NEU], MARKE_M_SPAETER),
]);
const CALL_NIE_GELISTET = adresseMitKennung(WIDGET_CALL, "call nie unter der bisherigen Marke gelistet");

test("Kompatibilitaetsvertrag U5: Kontrolle nach vorgerueckter Marke eine nie gelistete Adresse gegen eine andere getauscht liefert Befunde", () => {
  const vertrag = vierUnter([...DREI_OHNE_CALL, CALL_NIE_GELISTET], MARKE_M_SPAETER);
  const befunde = sperreVier(vertrag, NACH_VORGERUECKTER_MARKE);
  assert.equal(befunde.length, 1, `unter der schon vorgerueckten Marke ist das Tauschen nur ein fehlender Eintrag: ${befunde.join("\n")}`);
  assert.ok(befunde[0].includes(`${CALL_NEU} fehlt`), `die entfernte Adresse fehlt: ${befunde.join("\n")}`);
});

test("Kompatibilitaetsvertrag U5: Kontrolle unter der vorgerueckten Marke erst gewachsen, dann die alte Adresse gestrichen liefert genau den fehlenden Eintrag", () => {
  const frueher = [
    fassung("fassung-1", VIER_ADRESSEN, MARKE_M),
    fassung("fassung-2-marke-vorgerueckt", VIER_ADRESSEN, MARKE_M_SPAETER),
    fassung("fassung-3-neue-adresse-dazu", [...VIER_ADRESSEN, CALL_NEU], MARKE_M_SPAETER),
  ];
  const befunde = sperreVier(vierUnter([...DREI_OHNE_CALL, CALL_NEU], MARKE_M_SPAETER), frueher);
  assert.equal(befunde.length, 1, `genau ein Befund fuer die gestrichene Adresse: ${befunde.join("\n")}`);
  assert.ok(befunde[0].includes(`${CALL_ALT} fehlt`), `die gestrichene alte Adresse fehlt: ${befunde.join("\n")}`);
  assert.ok(!OHNE_VORLAUF.test(befunde[0]), `kein Vorrücken, also kein Befund zum Vorlauf: ${befunde.join("\n")}`);
});

test("Kompatibilitaetsvertrag U5: Kontrolle eine beim Vorruecken eingeschobene Adresse ohne Vorlauf bleibt ein Befund", () => {
  const liste = [...DREI_OHNE_CALL, CALL_NIE_GELISTET];
  const frueher = [fassung("fassung-1", VIER_ADRESSEN, MARKE_M), fassung("fassung-2-marke-vorgerueckt", liste, MARKE_M_SPAETER)];
  const befunde = sperreVier(vierUnter(liste, MARKE_M_SPAETER), frueher);
  assert.ok(befunde.some((zeile) => OHNE_VORLAUF.test(zeile)), befunde.join("\n"));
});

test("Kompatibilitaetsvertrag U5: nach vorgerueckter Marke kommt unter ihr eine weitere Adresse dazu (Gegenprobe)", () => {
  const vertrag = vierUnter([...DREI_OHNE_CALL, CALL_NEU, CALL_NIE_GELISTET], MARKE_M_SPAETER);
  assert.deepEqual(sperreVier(vertrag, NACH_VORGERUECKTER_MARKE), []);
  assert.deepEqual(sperreVier(vertrag, [...NACH_VORGERUECKTER_MARKE].reverse()), [], "unabhaengig von der Reihenfolge");
});

test("Kompatibilitaetsvertrag U4: Kontrolle neue call-Adresse am Draht, gelistet ist nur die alte, liefert einen Befund", () => {
  const vertrag = vierUnter(VIER_ADRESSEN, MARKE_M);
  const befunde = drahtAdressenBefunde(vertrag, "probe", drahtMitCall(CALL_NEU).probe);
  assert.equal(befunde.length, 1, `genau die nicht gelistete Adresse ist ein Befund: ${befunde.join("\n")}`);
  for (const teil of ["probe", CALL_NEU, `#${RUNBOOK_ANKER.widget}`]) assert.ok(befunde[0].includes(teil), befunde[0]);
});

test("Kompatibilitaetsvertrag U4: alle Draht-Adressen gelistet oder nichts veroeffentlicht ergibt keinen Befund (Gegenprobe)", () => {
  const draht = drahtMitCall(CALL_NEU, CALL_ALT).probe;
  assert.deepEqual(drahtAdressenBefunde(vierUnter([...VIER_ADRESSEN, CALL_NEU], MARKE_M), "probe", draht), []);
  assert.deepEqual(drahtAdressenBefunde(vierUnter([], null), "probe", draht), [], "ohne Veroeffentlichung gilt die Regel nicht");
});

const FUENFTES_WIDGET = "fuenftes";
const FUENFTE_ADRESSE = adresseMitKennung(FUENFTES_WIDGET, "fuenftes Widget");
const STAND_FUENF_WIDGETS = abgeleitet(STAND_VIER_WIDGETS, [
  setze([...PROFIL_P, "ressourcen"], [...HERMES_WIDGETS, FUENFTES_WIDGET].sort().map((widgetId) => ({ uri: adresseImVertrag(widgetId), mimeType: WIDGET_MIME }))),
]);
const MARKE_FUENF = Object.freeze({ datum: "2026-01-04", stand_sha256: standSha256(STAND_FUENF_WIDGETS) });
const FUENF_STAENDE = standAus(BASIS, STAND_VIER_WIDGETS, STAND_FUENF_WIDGETS);
function fuenfUnter(liste, marke) {
  const eintraege = [
    { ...ERSTFASSUNG, art: "bruch", stand_sha256: standSha256(STAND_VIER_WIDGETS) },
    { ...ERSTFASSUNG, art: "additiv", stand_sha256: standSha256(STAND_FUENF_WIDGETS) },
  ];
  return { ...STAND_FUENF_WIDGETS, veroeffentlichte_widget_uris: liste, veroeffentlichung: marke, aenderungen: [ERSTFASSUNG, ...eintraege] };
}
const FUENF_UNTER_M = Object.freeze({ quelle: "fuenftes-unter-m", vertrag: fuenfUnter([...VIER_ADRESSEN, FUENFTE_ADRESSE], MARKE_M) });
const sperreFuenf = (vertrag, fruehereVertraege) => veroeffentlichungsBefunde(vertrag, { standZu: FUENF_STAENDE, fruehereVertraege });

test("Kompatibilitaetsvertrag U4: Adresse eines additiv neuen fuenften Widgets darf gelistet sein (Gegenprobe)", () => {
  const befunde = geschuetzteUriBefunde(FUENF_UNTER_M.vertrag, { standZu: FUENF_STAENDE });
  assert.deepEqual(befunde, [], `die Adresse eines Widgets des aktuellen Stands ist erlaubt: ${befunde.join("\n")}`);
});

test("Kompatibilitaetsvertrag U4: Kontrolle Adresse eines fuenften Widgets ohne Veroeffentlichung liefert einen Befund", () => {
  const befunde = geschuetzteUriBefunde(fuenfUnter([FUENFTE_ADRESSE], null), { standZu: FUENF_STAENDE });
  assert.ok(befunde.some((zeile) => zeile.includes(FUENFTE_ADRESSE) && zeile.includes("keine URI des veroeffentlichten Stands")), befunde.join("\n"));
});

test("Kompatibilitaetsvertrag U5: fuenftes Widget unter Marke M gelistet, dann Marke darauf vorgerueckt ist gueltig (Gegenprobe)", () => {
  const unterM = sperreFuenf(FUENF_UNTER_M.vertrag, [fassung("fassung-unter-m", VIER_ADRESSEN, MARKE_M)]);
  assert.deepEqual(unterM, [], unterM.join("\n"));
  const frueher = [fassung("fassung-unter-m", VIER_ADRESSEN, MARKE_M), FUENF_UNTER_M];
  const vertrag = fuenfUnter([...VIER_ADRESSEN, FUENFTE_ADRESSE], MARKE_FUENF);
  const vorgerueckt = sperreFuenf(vertrag, frueher);
  assert.deepEqual(vorgerueckt, [], vorgerueckt.join("\n"));
  assert.deepEqual(geschuetzteUriBefunde(vertrag, { standZu: FUENF_STAENDE }), []);
});

test("Kompatibilitaetsvertrag U5: Kontrolle Marke auf ein fuenftes Widget vorgerueckt, das unter M nie gelistet war, liefert einen Befund", () => {
  const frueher = [fassung("fassung-unter-m", VIER_ADRESSEN, MARKE_M), { quelle: "fuenftes-ungelistet", vertrag: fuenfUnter(VIER_ADRESSEN, MARKE_M) }];
  const befunde = sperreFuenf(fuenfUnter([...VIER_ADRESSEN, FUENFTE_ADRESSE], MARKE_FUENF), frueher);
  assert.ok(befunde.some((zeile) => OHNE_VORLAUF.test(zeile)), befunde.join("\n"));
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
const vertragsDatei = (stand, aenderungen, marke = MARKE_BASIS) => {
  const vertrag = { ...stand, veroeffentlichte_widget_uris: [], aenderungen, ...(marke ? { veroeffentlichung: marke } : {}) };
  return `${JSON.stringify(vertrag, null, JSON_EINRUECKUNG)}\n`;
};
const ENDFASSUNG = Object.freeze({
  stand: STAND_ZWEIG_NACH_MERGE,
  aenderungen: [ERSTFASSUNG, EINTRAG_M1, EINTRAG_M2, EINTRAG_ZWEIG_NACH_MERGE],
  marke: MARKE_BASIS,
});

function gitProbe(repo, ...argumente) {
  return gitIn(repo, [...PROBE_IDENTITAET, ...argumente]).trim();
}

function schreibeVertrag(repo, { stand, aenderungen, marke }) {
  fs.writeFileSync(path.join(repo, VERTRAG_RELATIV), vertragsDatei(stand, aenderungen, marke));
}

function zweigMitHereingeholtemMaster(kontext, { markeAufM2 = MARKE_BASIS, endfassung = ENDFASSUNG } = {}) {
  const repo = probeRepository(kontext, { [VERTRAG_RELATIV]: vertragsDatei(BASIS, [ERSTFASSUNG]) });
  gitProbe(repo, "branch", "-M", "master");
  gitProbe(repo, "checkout", "-q", "-b", "zweig");
  schreibeVertrag(repo, { stand: STAND_ZWEIG_VOR_MERGE, aenderungen: [ERSTFASSUNG, EINTRAG_ZWEIG_VOR_MERGE], marke: MARKE_BASIS });
  commitAll(repo, "Zweig haengt seinen Eintrag an");
  const zweigCommit = gitProbe(repo, "rev-parse", "HEAD");
  gitProbe(repo, "checkout", "-q", "master");
  schreibeVertrag(repo, { stand: STAND_M1, aenderungen: [ERSTFASSUNG, EINTRAG_M1], marke: MARKE_BASIS });
  commitAll(repo, "master haengt M1 an");
  schreibeVertrag(repo, { stand: STAND_M2, aenderungen: [ERSTFASSUNG, EINTRAG_M1, EINTRAG_M2], marke: markeAufM2 });
  commitAll(repo, "master haengt M2 an");
  gitProbe(repo, "update-ref", "refs/remotes/hermes/master", "master");
  gitProbe(repo, "checkout", "-q", "zweig");
  gitProbe(repo, "merge", "-q", "-s", "ours", "--no-ff", "--no-commit", "master");
  schreibeVertrag(repo, endfassung);
  commitAll(repo, "master hereingeholt");
  const masterCommits = gitProbe(repo, "log", "--format=%H", "hermes/master").split("\n");
  return { repo, zweigCommit, masterCommits, vertrag: JSON.parse(fs.readFileSync(path.join(repo, VERTRAG_RELATIV), "utf8")) };
}

const veroeffentlichungIm = ({ repo, vertrag }) =>
  veroeffentlichungsBefunde(vertrag, { standZu: echteHistorie(repo, vertrag).standZu, fruehereVertraege: fruehereVertraegeAus(repo) });

test("Kompatibilitaetsvertrag U2/U5: Zweig mit hereingeholtem master und eigenem Eintrag am Ende ist gueltig", (kontext) => {
  const probe = zweigMitHereingeholtemMaster(kontext);
  const kette = pruefeKette(probe.vertrag, echteHistorie(probe.repo, probe.vertrag));
  assert.deepEqual(kette, [], `U2 muss nach dem Hereinholen von master gruen sein: ${kette.join("\n")}`);
  const sperrBefunde = veroeffentlichungIm(probe);
  assert.deepEqual(sperrBefunde, [], `U5 muss die Marke der Erstfassung gegen master gelten lassen: ${sperrBefunde.join("\n")}`);
});

test("Kompatibilitaetsvertrag U2: ein frueherer Zweig-Commit zaehlt nicht als committeter Stand", (kontext) => {
  const probe = zweigMitHereingeholtemMaster(kontext);
  const ganzerVerlauf = gitProbe(probe.repo, "log", "--format=%H", "--", VERTRAG_RELATIV).split("\n");
  assert.ok(ganzerVerlauf.includes(probe.zweigCommit), "das Repo muss den Zweig-Commit im Verlauf ab HEAD fuehren");
  const alteQuelle = [{ quelle: probe.zweigCommit, aenderungen: [ERSTFASSUNG, EINTRAG_ZWEIG_VOR_MERGE] }];
  const alterBefund = pruefeKette(probe.vertrag, { ...echteHistorie(probe.repo, probe.vertrag), fruehereKetten: alteQuelle });
  assert.ok(alterBefund.some((zeile) => zeile.includes(probe.zweigCommit)), "Gegenprobe: der Zweig-Commit stellt den Fehler nach");
  const quellen = committeteVertraege(probe.repo).map(({ commit }) => commit);
  assert.ok(!quellen.includes(probe.zweigCommit), `der Zweig-Commit darf kein frueherer Stand sein: ${quellen.join(", ")}`);
  assert.ok(quellen.every((commit) => probe.masterCommits.includes(commit)), "fruehere Staende kommen nur von master");
});

const KETTEN_BRUECHE_NACH_MERGE = [
  [
    "Eintrag von master geaendert",
    { ...ENDFASSUNG, aenderungen: [ERSTFASSUNG, { ...EINTRAG_M1, begruendung: `${EINTRAG_M1.begruendung} Nachtraeglich geaendert.` }, EINTRAG_M2, EINTRAG_ZWEIG_NACH_MERGE] },
    "nie aendern, nur anhaengen",
  ],
  ["Eintrag von master entfernt", { stand: STAND_M1, aenderungen: [ERSTFASSUNG, EINTRAG_M1], marke: MARKE_BASIS }, "nie entfernen"],
];

for (const [name, endfassung, merkmal] of KETTEN_BRUECHE_NACH_MERGE) {
  test(`Kompatibilitaetsvertrag U2: Kontrolle ${name} nach hereingeholtem master liefert einen Befund`, (kontext) => {
    const probe = zweigMitHereingeholtemMaster(kontext, { endfassung });
    const befunde = pruefeKette(probe.vertrag, echteHistorie(probe.repo, probe.vertrag));
    const vonMaster = befunde.filter((zeile) => zeile.includes(merkmal) && probe.masterCommits.some((commit) => zeile.includes(commit)));
    assert.ok(vonMaster.length > 0, `U2 muss "${merkmal}" mit einem master-Commit melden: ${JSON.stringify(befunde)}`);
  });
}

const MARKEN_BRUECHE_NACH_MERGE = [
  ["Marke von master entfernt", { endfassung: { ...ENDFASSUNG, marke: null } }, "veroeffentlichung: entfernt, stand in "],
  [
    "Marke von master zurueckgesetzt",
    { markeAufM2: MARKE_M1, endfassung: ENDFASSUNG },
    "veroeffentlichung: zeigt auf einen aelteren Stand als in ",
  ],
];

for (const [name, aufbau, praefix] of MARKEN_BRUECHE_NACH_MERGE) {
  test(`Kompatibilitaetsvertrag U5: Kontrolle ${name} nach hereingeholtem master liefert einen Befund`, (kontext) => {
    const probe = zweigMitHereingeholtemMaster(kontext, aufbau);
    const befunde = veroeffentlichungIm(probe);
    const vonMaster = befunde.filter((zeile) => probe.masterCommits.some((commit) => zeile.startsWith(`${praefix}${commit}`)));
    assert.ok(vonMaster.length > 0, `U5 muss "${praefix}<master-commit>" melden: ${JSON.stringify(befunde)}`);
  });
}

test("Kompatibilitaetsvertrag U2/U5: ohne master-Ref wirft das Lesen der Historie statt still auf HEAD zu pruefen", (kontext) => {
  const repo = probeRepository(kontext, { [VERTRAG_RELATIV]: vertragsDatei(BASIS, [ERSTFASSUNG]) });
  assert.throws(() => committeteVertraege(repo), (fehler) => MASTER_REFS.every((ref) => fehler.message.includes(ref)));
  assert.throws(() => echteHistorie(repo), /hermes\/master/);
});

const PAKET = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const UMGEBUNG = {
  exists: (relativ) => fs.existsSync(path.join(ROOT, relativ)),
  skripte: Object.keys(PAKET.scripts),
};

test("Kompatibilitaetsvertrag R1: Kontrolle - falscher Pfad, unbekanntes Skript, interne Kennung", () => {
  const anker = Object.values(RUNBOOK_ANKER).map((name) => `<a id="${name}"></a>`);
  const text = `${anker.join("\n")}\nSiehe \`src/gibt-es-nicht.js:12\`, dann npm run gibt-es-nicht, Befund T-99.`;
  assert.deepEqual(runbookBefunde(text, UMGEBUNG), [
    "Verweis auf nicht existierende Datei: src/gibt-es-nicht.js",
    "npm run gibt-es-nicht: kein Skript in package.json",
    "interne Kennung: T-99",
  ]);
  assert.ok(runbookBefunde("ohne Anker", UMGEBUNG).some((zeile) => zeile.startsWith("Anker fehlt")));
});
