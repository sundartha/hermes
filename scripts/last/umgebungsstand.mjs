import { COMMIT_MUSTER } from "../../tools/deploy-weg/ausgabe.mjs";
import { renderKonto, renderZugang } from "../../tools/deploy-weg/netz.mjs";
import { HERMES_RENDER_SERVICE_ID, INIT_WEBHOOK_ORIGIN } from "../../src/elevenlabs/init-webhook-ziel.ts";
import { nichtGemessen } from "./messwert.mjs";
import { datenbankId } from "./ressourcen-render.mjs";
import { antwortText, leseHealthz, leseRenderZugang } from "./wechsel.mjs";
import { STAGING_DIENST } from "./ziel.mjs";

const HTTP_OK = 200;
const PRODUKTION_DATENBANK = "hermes-db";
const COMMIT_KURZ = 7;
const ANGABEN = Object.freeze({ serverPlan: "Server-Plan", instanzen: "Instanzen", datenbankPlan: "Datenbank-Plan", commit: "Commit" });

const istPlan = (wert) => typeof wert === "string" && wert !== "";

function angabe({ status, wert }, gueltig) {
  if (status !== HTTP_OK) return nichtGemessen(`Render gibt ${antwortText(status)}`);
  return gueltig(wert) ? wert : nichtGemessen("Render nennt keinen Wert");
}

async function leseServer(zugang, serviceId) {
  const { status, daten } = await renderZugang({ ...zugang, serviceId }).dienst();
  const { plan, numInstances } = daten?.serviceDetails ?? {};
  return { serverPlan: angabe({ status, wert: plan }, istPlan), instanzen: angabe({ status, wert: numInstances }, Number.isInteger) };
}

async function leseBeiRender(zugang, { serviceId, liesDatenbankPlan }) {
  if (zugang.renderSchluessel === "") {
    const grund = nichtGemessen("RENDER_API_KEY fehlt");
    return { serverPlan: grund, instanzen: grund, datenbankPlan: grund };
  }
  const [server, datenbankPlan] = await Promise.all([leseServer(zugang, serviceId), liesDatenbankPlan(renderKonto(zugang))]);
  return { ...server, datenbankPlan };
}

export function leseStagingStand(zugang, datenbankAdresse) {
  const id = datenbankId(datenbankAdresse);
  return leseBeiRender(zugang, {
    serviceId: STAGING_DIENST,
    liesDatenbankPlan: async (konto) => {
      if (id === undefined) return nichtGemessen("Die Datenbank liegt nicht bei Render");
      const { status, daten } = await konto.datenbank(id);
      return angabe({ status, wert: daten?.plan }, istPlan);
    },
  });
}

async function leseProduktionsCommit() {
  const antwort = await leseHealthz({ abfrage: fetch, basis: INIT_WEBHOOK_ORIGIN });
  return COMMIT_MUSTER.test(antwort?.commit ?? "") ? antwort.commit : nichtGemessen("/healthz antwortet nicht gültig");
}

export async function leseProduktionsStand(umgebung) {
  const zugang = leseRenderZugang(umgebung, (umgebung.RENDER_API_KEY ?? "").trim());
  const [beiRender, commit] = await Promise.all([
    leseBeiRender(zugang, {
      serviceId: HERMES_RENDER_SERVICE_ID,
      liesDatenbankPlan: async (konto) => {
        const { status, lesbar, datenbank } = await konto.datenbankNamens(PRODUKTION_DATENBANK);
        if (lesbar && datenbank === null) return nichtGemessen(`Render nennt nicht genau eine Datenbank ${PRODUKTION_DATENBANK}`);
        return angabe({ status, wert: datenbank?.plan }, istPlan);
      },
    }),
    leseProduktionsCommit(),
  ]);
  return { ...beiRender, commit };
}

const istGelesen = (wert) => wert?.nichtGemessen === undefined;

function alsZelle(feld, wert) {
  if (!istGelesen(wert)) return `nicht lesbar: ${wert.nichtGemessen}`;
  return feld === "commit" ? wert.slice(0, COMMIT_KURZ) : String(wert);
}

function stagingZelle(feld, messungen) {
  if (messungen.length === 0) return "nicht gemessen";
  const gelesenZuerst = [true, false].flatMap((gelesen) => messungen.filter(({ wert }) => istGelesen(wert) === gelesen));
  const artenJeText = Map.groupBy(gelesenZuerst, ({ wert }) => alsZelle(feld, wert));
  const [[haupttext], ...weitere] = artenJeText;
  return [haupttext, ...weitere.map(([text, eintraege]) => `${text} (${eintraege.map(({ art }) => art).join(", ")})`)].join(", ");
}

export function vergleicheUmgebungen(gemesseneArten, produktion) {
  return Object.entries(ANGABEN).map(([feld, name]) => {
    const messungen = gemesseneArten
      .map(({ art, commit, stand }) => ({ art, wert: { ...stand, commit }[feld] }))
      .filter(({ wert }) => wert !== undefined);
    const weichtAb = istGelesen(produktion[feld]) && messungen.some(({ wert }) => istGelesen(wert) && wert !== produktion[feld]);
    return { name, staging: stagingZelle(feld, messungen), produktion: alsZelle(feld, produktion[feld]), weichtAb };
  });
}
