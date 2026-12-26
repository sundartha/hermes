import { env } from "node:process";
import { pathToFileURL } from "node:url";

import { renderKonto, renderZugang } from "../../tools/deploy-weg/netz.mjs";
import { LASTMODUS_ARTEN } from "./arten.mjs";
import { lastmodusAmDienst, normalmodusAmDienst } from "./soll.mjs";
import { antwortText, leseRenderDienst, leseRenderZugang, pruefeAutoDeployAus, renderNichtLesbar } from "./wechsel.mjs";
import { abbruch, pruefeUmstellZiel, STAGING_DIENST, STAGING_GRUPPEN } from "./ziel.mjs";

const ARGUMENTE_AB = 2;
const EXIT_ROT = 1;
const HTTP_OK = 200;
const HTTP_ERFOLG_BIS = 300;
const HTTP_UNBEKANNT = 404;
const LAST = "last";
const NORMAL = "normal";
const AUFRUF = "Aufruf: ART=<art> node scripts/last/modus.mjs last oder node scripts/last/modus.mjs normal.";

function leseSoll(modus, art) {
  if (modus === NORMAL) return normalmodusAmDienst();
  if (modus !== LAST) abbruch("modus_unbekannt", AUFRUF);
  if (!LASTMODUS_ARTEN.includes(art)) abbruch("art_unbekannt", `ART muss eine dieser Arten sein: ${LASTMODUS_ARTEN.join(", ")}.`);
  return lastmodusAmDienst(art);
}

function leseZugang(umgebung) {
  const schluessel = (umgebung.RENDER_API_KEY ?? "").trim();
  if (schluessel === "") abbruch("zugaenge_fehlen", "Nicht gesetzt: RENDER_API_KEY.");
  return leseRenderZugang(umgebung, schluessel);
}

async function leseGruppe(konto, name, dienst) {
  const { status, lesbar, gruppe } = await konto.gruppe(name);
  if (!lesbar) renderNichtLesbar(status, `die Gruppe ${name}`);
  if (gruppe === null) abbruch("render_gruppe_unerwartet", `Bei Render muss es genau eine Variablengruppe ${name} geben.`);
  if (!Array.isArray(gruppe.serviceLinks)) renderNichtLesbar(status, `die Verknüpfungen der Gruppe ${name}`);
  return { name, id: gruppe.id, verknuepft: gruppe.serviceLinks.some(({ id }) => id === dienst) };
}

async function leseWert(render, name) {
  const { status, daten } = await render.wertLesen(name);
  if (status === HTTP_UNBEKANNT) return [name, undefined];
  if (status !== HTTP_OK || typeof daten?.value !== "string") renderNichtLesbar(status, `den Wert ${name}`);
  return [name, daten.value];
}

async function leseIst({ zugang, render, konto, dienst, gruppen, modus, namen }) {
  const daten = await leseRenderDienst(zugang);
  if (modus === LAST) pruefeAutoDeployAus(daten);
  const instanzen = daten.serviceDetails.numInstances;
  if (!Number.isInteger(instanzen)) renderNichtLesbar(HTTP_OK, "die Zahl der Instanzen");
  const [last, normal, werte] = await Promise.all([
    leseGruppe(konto, gruppen.last, dienst),
    leseGruppe(konto, gruppen.normal, dienst),
    Promise.all(namen.map((name) => leseWert(render, name))),
  ]);
  return { instanzen, gruppen: { last, normal }, werte: Object.fromEntries(werte) };
}

function wertSchritt(render, name, wert) {
  if (wert === undefined) return { text: `${name} entfernen`, aendere: () => render.wertEntfernen(name) };
  return { text: `${name} setzen`, aendere: () => render.wertSetzen(name, wert) };
}

function planeSchritte({ ist, soll, modus, dienst, render, konto }) {
  const richtige = ist.gruppen[modus];
  const falsche = ist.gruppen[modus === LAST ? NORMAL : LAST];
  const schritte = [];
  if (falsche.verknuepft) schritte.push({ text: `Gruppe ${falsche.name} lösen`, aendere: () => konto.gruppeLoesen(falsche.id, dienst) });
  for (const [name, wert] of Object.entries(soll.werte)) {
    if (ist.werte[name] !== wert) schritte.push(wertSchritt(render, name, wert));
  }
  if (!richtige.verknuepft) schritte.push({ text: `Gruppe ${richtige.name} verknüpfen`, aendere: () => konto.gruppeVerknuepfen(richtige.id, dienst) });
  if (ist.instanzen !== soll.instanzen) schritte.push({ text: "Zahl der Instanzen setzen", aendere: () => render.instanzenSetzen(soll.instanzen) });
  return schritte;
}

async function fuehreAus({ text, aendere }) {
  const { status } = await aendere();
  if (status >= HTTP_OK && status < HTTP_ERFOLG_BIS) return;
  abbruch("umstellen_gescheitert", `Schritt „${text}“ bei Render: ${antwortText(status)}. Prüfen, ob RENDER_API_KEY hermes-staging ändern darf und ob Render gestört ist.`);
}

export async function stelleModusHer({ modus, art, umgebung, dienst = STAGING_DIENST, gruppen = STAGING_GRUPPEN, ausgabe = console.log }) {
  pruefeUmstellZiel({ dienst, gruppen });
  const soll = leseSoll(modus, art);
  const zugang = leseZugang(umgebung);
  const render = renderZugang({ ...zugang, serviceId: dienst });
  const konto = renderKonto(zugang);
  const ist = await leseIst({ zugang, render, konto, dienst, gruppen, modus, namen: Object.keys(soll.werte) });
  const schritte = planeSchritte({ ist, soll, modus, dienst, render, konto });
  for (const schritt of schritte) {
    await fuehreAus(schritt);
    ausgabe(`Render, hermes-staging: ${schritt.text}: erledigt`);
  }
  if (schritte.length === 0) ausgabe(`Render, hermes-staging: Modus ${modus} ist schon eingestellt`);
}

async function main(argumente) {
  if (argumente.length !== 1) abbruch("aufruf_unbekannt", AUFRUF);
  await stelleModusHer({ modus: argumente[0], art: env.ART, umgebung: env });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(ARGUMENTE_AB)).catch((fehler) => {
    console.error(fehler.message);
    process.exit(EXIT_ROT);
  });
}
