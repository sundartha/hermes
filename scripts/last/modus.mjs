import { appendFileSync } from "node:fs";
import { env } from "node:process";
import { pathToFileURL } from "node:url";

import { zeileBauen } from "../../tools/deploy-weg/ausgabe.mjs";
import { statusBeobachter } from "../../tools/deploy-weg/deploy.mjs";
import { renderKonto, renderZugang } from "../../tools/deploy-weg/netz.mjs";
import { abwarten, ECHTE_UHR, STAGING_TAKTE, wiederholenBisFrist } from "../../tools/deploy-weg/takt.mjs";
import { STAGING_ARTEN } from "./arten.mjs";
import { beendeMitErgebnis } from "./ergebnis-datei.mjs";
import { adresseAmDienst } from "./lastdatenbank.mjs";
import { abweichendeWerte, lastmodusAmDienst, normalmodusAmDienst } from "./soll.mjs";
import { beauftrage, bringeErsatzAufStand, DIENST_STAGING, leseInstanz, leseVorabKontext, leseZugaenge, ZUGAENGE } from "./vorab.mjs";
import { antwortText, laufendeInstanzen, leseRenderDienst, leseRenderZugang, pruefeAutoDeployAus, renderNichtLesbar } from "./wechsel.mjs";
import { abbruch, pruefeUmstellZiel, STAGING_ADRESSE, STAGING_DIENST, STAGING_GRUPPEN } from "./ziel.mjs";

const ARGUMENTE_AB = 2;
const EXIT_GRUEN = 0;
const HTTP_OK = 200;
const HTTP_ERFOLG_BIS = 300;
const HTTP_UNBEKANNT = 404;
const HTTP_NICHT_BEREIT = 503;
const STATUS_LESBAR = Object.freeze([HTTP_OK, HTTP_NICHT_BEREIT]);
const LESE_TAKTE = Object.freeze({ taktMs: 20_000, fristMs: 80_000 });
const ZUGAENGE_NORMAL = Object.freeze({ statusToken: ZUGAENGE.statusToken, renderSchluessel: ZUGAENGE.renderSchluessel, datenbank: ZUGAENGE.datenbank, commit: ZUGAENGE.commit });
const DATENBANK = "DATABASE_URL";
const LAST = "last";
const NORMAL = "normal";
const AUFRUF = "Aufruf: ART=<art> node scripts/last/modus.mjs last oder node scripts/last/modus.mjs normal.";

function leseSoll(modus, art) {
  if (modus === NORMAL) return normalmodusAmDienst();
  if (modus !== LAST) abbruch("modus_unbekannt", AUFRUF);
  if (!STAGING_ARTEN.includes(art)) abbruch("art_unbekannt", `ART muss eine dieser Arten sein: ${STAGING_ARTEN.join(", ")}.`);
  return lastmodusAmDienst(art);
}

function leseKontext({ modus, art, umgebung, abfrage, uhr }) {
  if (modus === LAST) return leseVorabKontext({ art, umgebung, abfrage, uhr });
  const werte = leseZugaenge(umgebung, ZUGAENGE_NORMAL);
  return { werte, abfrage, uhr, zugangRender: leseRenderZugang(umgebung, werte.renderSchluessel) };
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

function mitDatenbank(soll, { modus, ist, werte }) {
  const adresse = adresseAmDienst({ amDienst: ist.werte[DATENBANK], adresse: werte.datenbank, imLastmodus: modus === LAST });
  return { ...soll, werte: { ...soll.werte, [DATENBANK]: adresse } };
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

async function leseAbweichende({ abfrage, werte }, soll) {
  const { http, grenzen } = await leseInstanz({ abfrage, basis: STAGING_ADRESSE, statusToken: werte.statusToken }).catch(() => ({}));
  return STATUS_LESBAR.includes(http) ? abweichendeWerte(soll.gemeldet, grenzen).map(([name]) => name) : undefined;
}

async function fehltNochAufStaging(kontext, soll, alte = new Set()) {
  const laufend = await laufendeInstanzen(kontext.zugangRender).catch(() => undefined);
  if (laufend === undefined) return "Render gibt die laufenden Instanzen nicht lesbar heraus";
  if (laufend.some((id) => alte.has(id))) return "bei Render läuft noch eine alte Instanz";
  if (laufend.length !== soll.instanzen) return "bei Render läuft nicht die verlangte Zahl an Instanzen";
  const abweichend = await leseAbweichende(kontext, soll);
  if (abweichend === undefined) return "/intern/status antwortet nicht lesbar";
  return abweichend.length === 0 ? undefined : `/intern/status meldet andere Werte für ${abweichend.join(", ")}`;
}

async function laeuftSchonImSoll(kontext, soll) {
  const { fertig } = await wiederholenBisFrist({ uhr: kontext.uhr, ...LESE_TAKTE }, async () => ({ fertig: (await fehltNochAufStaging(kontext, soll)) === undefined }));
  return fertig;
}

async function leseAlteInstanzenNachDemSkalieren({ zugangRender, uhr }, soll) {
  const { alte } = await wiederholenBisFrist({ uhr, ...LESE_TAKTE }, async ({ letzter }) => {
    const gelesen = laufendeInstanzen(zugangRender);
    const laufend = await (letzter ? gelesen : gelesen.catch(() => []));
    return { fertig: laufend.length >= soll.instanzen, alte: laufend };
  });
  return new Set(alte);
}

async function leseDeploys(render) {
  const { status, daten } = await render.liste();
  const lesbar = status === HTTP_OK && Array.isArray(daten);
  return { status, lesbar, deploys: lesbar ? daten.map((eintrag) => eintrag?.deploy).filter(Boolean) : [] };
}

async function leseBekannteDeploys(render) {
  const { status, lesbar, deploys } = await leseDeploys(render);
  if (!lesbar) renderNichtLesbar(status, "die Liste der Deploys von hermes-staging");
  return new Set(deploys.map(({ id }) => id));
}

function deployBeobachter({ render, bekannte, commit, ausgabe }) {
  const melder = { melde: (schluessel, werte) => ausgabe(`Render, hermes-staging: ${zeileBauen(schluessel, werte)}`) };
  let beobachte;
  return async () => {
    if (beobachte === undefined) {
      const { deploys } = await leseDeploys(render);
      const eigener = deploys.find((deploy) => !bekannte.has(deploy.id) && deploy.commit?.id === commit);
      if (eigener === undefined) return false;
      beobachte = statusBeobachter({ render, ausgabe: melder }, { id: eigener.id });
    }
    const ende = await beobachte();
    if (ende?.live === false) abbruch("deploy_gescheitert", `Der Deploy von hermes-staging endet mit ${ende.endzustand}. Den Deploy bei Render ansehen.`);
    return ende?.live === true;
  };
}

async function liefereAus(kontext, { render, soll, bekannte, ausgabe }) {
  const alte = await leseAlteInstanzenNachDemSkalieren(kontext, soll);
  await beauftrage(DIENST_STAGING, kontext);
  const istLive = deployBeobachter({ render, bekannte, commit: kontext.werte.commit, ausgabe });
  let live = false;
  let fehlt = "der Deploy ist nicht live";
  const { schutzgrenze, minuten } = await abwarten({ uhr: kontext.uhr, ...STAGING_TAKTE }, async () => {
    live ||= await istLive();
    if (live) fehlt = await fehltNochAufStaging(kontext, soll, alte);
    return fehlt === undefined ? true : undefined;
  });
  if (schutzgrenze) abbruch("modus_nicht_erreicht", `hermes-staging ist ${minuten} Minuten nach dem Ausliefern nicht im verlangten Modus: ${fehlt}. Den Deploy bei Render ansehen.`);
}

export async function stelleModusHer({
  modus,
  art,
  umgebung,
  dienst = STAGING_DIENST,
  gruppen = STAGING_GRUPPEN,
  abfrage = fetch,
  uhr = ECHTE_UHR,
  ausgabe = console.log,
}) {
  pruefeUmstellZiel({ dienst, gruppen });
  const soll = leseSoll(modus, art);
  const kontext = leseKontext({ modus, art, umgebung, abfrage, uhr });
  const zugang = kontext.zugangRender;
  const render = renderZugang({ ...zugang, serviceId: dienst });
  const konto = renderKonto(zugang);
  const ist = await leseIst({ zugang, render, konto, dienst, gruppen, modus, namen: [...Object.keys(soll.werte), DATENBANK] });
  const schritte = planeSchritte({ ist, soll: mitDatenbank(soll, { modus, ist, werte: kontext.werte }), modus, dienst, render, konto });
  if (schritte.length === 0 && (await laeuftSchonImSoll(kontext, soll))) {
    ausgabe(`Render, hermes-staging: Modus ${modus} ist schon eingestellt`);
    return;
  }
  const bekannte = await leseBekannteDeploys(render);
  if (modus === LAST) await bringeErsatzAufStand(kontext);
  for (const schritt of schritte) {
    await fuehreAus(schritt);
    ausgabe(`Render, hermes-staging: ${schritt.text}: erledigt`);
  }
  await liefereAus(kontext, { render, soll, bekannte, ausgabe });
  ausgabe(`hermes-staging läuft im Modus ${modus}`);
}

async function main(argumente) {
  if (argumente.length !== 1) abbruch("aufruf_unbekannt", AUFRUF);
  await stelleModusHer({ modus: argumente[0], art: env.ART, umgebung: env });
  return EXIT_GRUEN;
}

function nenneAufDerSeite(fehler) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${fehler.message}\n`);
  throw fehler;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await beendeMitErgebnis(() => main(process.argv.slice(ARGUMENTE_AB)).catch(nenneAufDerSeite));
}
