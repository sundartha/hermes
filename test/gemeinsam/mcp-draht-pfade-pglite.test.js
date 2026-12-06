import test from "node:test";
import assert from "node:assert/strict";
import { ROOT } from "../helpers.js";
import VERTRAG from "../../docs/mcp-vertrag.json" with { type: "json" };
import { befundZeile, klassifiziere, standAusDraht, teilstand, widgetUri } from "../mcp-vertrag-pruefung.js";
import { jsonNutzer, testBestand } from "./json-speicher-nutzung.js";

const DIESER_TEST = "test/gemeinsam/mcp-draht-pfade-pglite.test.js";
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const UI_ON = Object.freeze({ MCP_UI_ENABLED: "true" });
const MIT_RESSOURCEN = Object.freeze({ ressourcen: true, zusatzUris: VERTRAG.veroeffentlichte_widget_uris });
const NEUE_EXPORTE = ["legacySnapshotPglite", "tokenSnapshotPglite", "oauthSnapshotPglite", "MCP_WIRE_PATHS_PGLITE"];
const BESTEHENDE_LABELS = [
  "HTTP Legacy, ohne Consult",
  "HTTP Legacy, mit Consult",
  "HTTP OAuth, ohne Consult",
  "HTTP OAuth, mit Consult",
  "HTTP OAuth, ohne Mandant",
  "stdio, ohne Consult-Env",
  "stdio, mit Consult-Env",
];

const {
  CONSULT_ON,
  OAUTH_SUBJECT,
  NO_TENANT_SUBJECT,
  legacySnapshotPglite,
  tokenSnapshotPglite,
  oauthSnapshotPglite,
  MCP_WIRE_PATHS_PGLITE,
} = await import("../mcp-draht-pfade.js");

function neuerExport(name, wert) {
  assert.ok(wert !== undefined, `test/mcp-draht-pfade.js muss die pglite-Fassung ${name} exportieren`);
  return wert;
}

const legacy = (env, optionen) => neuerExport("legacySnapshotPglite", legacySnapshotPglite)(env, optionen);
const token = (env, optionen) => neuerExport("tokenSnapshotPglite", tokenSnapshotPglite)(env, optionen);
const oauth = (optionen) => neuerExport("oauthSnapshotPglite", oauthSnapshotPglite)(optionen);

const PROFILE = Object.freeze([
  { id: "http-legacy", messen: () => legacy({}, MIT_RESSOURCEN) },
  { id: "http-legacy-consult", messen: () => legacy(CONSULT_ON, MIT_RESSOURCEN) },
  { id: "http-legacy-ui", ui: true, messen: () => legacy(UI_ON, MIT_RESSOURCEN) },
  { id: "http-token", messen: () => token({}, MIT_RESSOURCEN) },
  { id: "http-oauth", messen: () => oauth({ subject: OAUTH_SUBJECT, ...MIT_RESSOURCEN }) },
  {
    id: "http-oauth-consult",
    messen: () => oauth({ subject: OAUTH_SUBJECT, env: CONSULT_ON, ...MIT_RESSOURCEN }),
  },
  { id: "http-oauth-ohne-mandant", messen: () => oauth({ subject: NO_TENANT_SUBJECT, ...MIT_RESSOURCEN }) },
]);

function pruefeVertrag(profilId, gemessen) {
  const befunde = klassifiziere(teilstand(VERTRAG, profilId), standAusDraht({ [profilId]: gemessen }));
  assert.deepEqual(befunde.map(befundZeile), [], `pglite-Fassung weicht beim Profil ${profilId} vom Vertrag ab`);
}

function pruefeAnmeldung(gemessen) {
  assert.equal(gemessen.ohneTokenStatus, HTTP_UNAUTHORIZED, "tools/list ohne Token muss mit 401 abgelehnt werden");
  if (!gemessen.interfaceIp) return;
  assert.equal(gemessen.interfaceIp.ohneToken, HTTP_UNAUTHORIZED, "Interface-IP ohne Token muss 401 liefern");
  assert.equal(gemessen.interfaceIp.mitToken, HTTP_FORBIDDEN, "Interface-IP mit Token: kein Mandant, 403");
}

function pruefeWidgets(gemessen) {
  assert.ok(gemessen.resources.length > 0, "mit MCP_UI_ENABLED muss die Ressourcenliste Widgets enthalten");
  const referenziert = gemessen.tools.map(widgetUri).filter(Boolean);
  assert.ok(referenziert.length > 0, "mit MCP_UI_ENABLED muss mindestens ein Werkzeug ein Widget veroeffentlichen");
  for (const uri of new Set([...referenziert, ...VERTRAG.veroeffentlichte_widget_uris])) {
    assert.ok(gemessen.lesbar.includes(uri), `Widget ${uri} muss lesbar sein`);
    assert.ok(gemessen.inhalte[uri]?.length > 0, `Widget ${uri} muss Inhalt liefern`);
  }
}

for (const profil of PROFILE) {
  test(`pglite-Drahtpfad liefert fuer das Profil ${profil.id} Werkzeuge und instructions wie im Vertrag`, async () => {
    const gemessen = await profil.messen();
    assert.equal(typeof gemessen.instructions, "string", `${profil.id}: instructions muss ein Text sein`);
    assert.ok(gemessen.instructions.length > 0, `${profil.id}: instructions darf nicht leer sein`);
    if (profil.id === "http-token") pruefeAnmeldung(gemessen);
    if (profil.ui) pruefeWidgets(gemessen);
    pruefeVertrag(profil.id, gemessen);
  });
}

test("pglite-Drahtpfad Token ohne Ressourcen-Option liefert nur Werkzeuge und lehnt ohne Token ab", async () => {
  const gemessen = await token();
  assert.equal(gemessen.ohneTokenStatus, HTTP_UNAUTHORIZED, "tools/list ohne Token muss mit 401 abgelehnt werden");
  assert.ok(gemessen.tools.length > 0, "mit Token muss die Werkzeugliste geliefert werden");
  assert.equal(gemessen.resources, undefined, "ohne ressourcen: true keine Ressourcenliste");
});

for (const label of BESTEHENDE_LABELS) {
  test(`pglite-Pfadliste hat dieselben Labels wie MCP_WIRE_PATHS und jeder Eintrag liefert tools und instructions (${label})`, async () => {
    const pfade = neuerExport("MCP_WIRE_PATHS_PGLITE", MCP_WIRE_PATHS_PGLITE);
    assert.deepEqual(pfade.map((pfad) => pfad.label), BESTEHENDE_LABELS, "Labels der pglite-Pfadliste");
    const gemessen = await pfade.find((pfad) => pfad.label === label).snapshot();
    assert.ok(Array.isArray(gemessen.tools) && gemessen.tools.length > 0, `${label}: tools fehlt`);
    assert.equal(typeof gemessen.instructions, "string", `${label}: instructions fehlt`);
  });
}

test("ein Test, der nur die pglite-Fassungen importiert, zaehlt nicht als Nutzer des JSON-Speichers", () => {
  const nutzer = jsonNutzer(testBestand(ROOT));
  assert.equal(nutzer.includes(DIESER_TEST), false, `${DIESER_TEST} darf den JSON-Speicher nicht nutzen`);
  for (const name of NEUE_EXPORTE) {
    const probe = `import { ${name} } from "../mcp-draht-pfade.js";\nexport const lauf = () => ${name}();`;
    const bestand = new Map([...testBestand(ROOT), ["test/anrufe/probe-pglite-draht.test.js", probe]]);
    assert.equal(jsonNutzer(bestand).includes("test/anrufe/probe-pglite-draht.test.js"), false, `${name} zaehlt als JSON-Nutzung`);
  }
});
