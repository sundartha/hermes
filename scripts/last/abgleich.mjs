import { HERMES_RENDER_SERVICE_ID } from "../../src/elevenlabs/init-webhook-ziel.ts";
import { alsText, hervorgehoben, tabelle } from "./markdown.mjs";
import { leseZuwachsJe, METRIK_STAGING, SCHRITT_S } from "./metrik.mjs";
import { leseZugaenge, ZUGAENGE } from "./vorab.mjs";

const MS_JE_S = 1000;
const S_JE_TAG = 86_400;
const TAGE_ANBIETER = 7;
const SENDEVERZUG_S = 90;
const MINDEST_MESSUNGEN = 20;
const HOECHSTENS_FACH = 2;
const P95 = 0.95;
const OHNE_WERT = "–";
const NICHT_IM_TEST = "im Test nicht gemessen";
const ZU_WENIGE = "zu wenige Messungen";
const METRIK_PRODUKTION = Object.freeze({ name: "die Produktion", dienst: HERMES_RENDER_SERVICE_ID });
const METRIK_ZUGAENGE = Object.freeze({ adresse: ZUGAENGE.metrikUrl, token: ZUGAENGE.metrikToken });
const WERTSPALTEN = ["Durchschnitt Test", "Durchschnitt Produktion", "p95 Test (geschätzt)", "p95 Produktion (geschätzt)", "Vergleich"];
const TAG_FORMAT = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });
const UHRZEIT_FORMAT = new Intl.DateTimeFormat("de-DE", { timeStyle: "short", timeZone: "UTC" });

const ANBIETER = Object.freeze({
  name: "der Anbieter",
  ueberschrift: "Je Anbieter und Vorgang",
  metrik: "hermes_anbieter_dauer_milliseconds",
  labels: Object.freeze({ anbieter: "Anbieter", vorgang: "Vorgang" }),
  produktion: Object.freeze({ text: `${TAGE_ANBIETER} Tage`, fensterS: TAGE_ANBIETER * S_JE_TAG }),
  nurImTestGemessene: false,
});

const ROUTEN = Object.freeze({
  name: "der Routen",
  ueberschrift: "Je Route",
  metrik: "hermes_http_server_duration_milliseconds",
  labels: Object.freeze({ method: "Methode", route: "Route" }),
  produktion: Object.freeze({ text: "24 Stunden", fensterS: S_JE_TAG }),
  nurImTestGemessene: true,
});

const grenzeAus = (le) => (le === "+Inf" ? Infinity : Number(le));

function schaetzeP95(stufen, anzahl) {
  const rang = P95 * anzahl;
  const stelle = stufen.findIndex((stufe) => stufe.anzahl >= rang);
  const { bis, anzahl: mitStufe } = stufen[stelle];
  const { bis: von, anzahl: davor } = stufen[stelle - 1] ?? { bis: 0, anzahl: 0 };
  const ms = bis === Infinity ? undefined : von + ((bis - von) * (rang - davor)) / (mitStufe - davor);
  return { von, bis, ms };
}

function fasseGruppeZusammen({ labels, stufen, summe }) {
  const sortiert = stufen.toSorted((eine, andere) => eine.bis - andere.bis);
  const { bis, anzahl } = sortiert.at(-1);
  if (bis !== Infinity || anzahl === 0 || summe === undefined) return undefined;
  return { labels, anzahl, durchschnitt: summe / anzahl, p95: schaetzeP95(sortiert, anzahl) };
}

async function leseDauern(zugang, { metrik, labels }, zeitraum) {
  const namen = Object.keys(labels);
  const schluessel = (gruppe) => JSON.stringify(namen.map((name) => gruppe[name]));
  const [stufen, summen] = await Promise.all([
    leseZuwachsJe(zugang, { ...zeitraum, name: `${metrik}_bucket`, nach: [...namen, "le"] }),
    leseZuwachsJe(zugang, { ...zeitraum, name: `${metrik}_sum`, nach: namen }),
  ]);
  const summeJe = new Map(summen.map((reihe) => [schluessel(reihe.labels), reihe.wert]));
  const gruppen = Map.groupBy(stufen, (reihe) => schluessel(reihe.labels));
  const dauern = [...gruppen].map(([name, reihen]) => [name, fasseGruppeZusammen({
    labels: reihen[0].labels,
    stufen: reihen.map((reihe) => ({ bis: grenzeAus(reihe.labels.le), anzahl: reihe.wert })),
    summe: summeJe.get(name),
  })]);
  return new Map(dauern.filter(([, dauer]) => dauer !== undefined));
}

const mehrAlsDasDoppelte = (einer, anderer) => Math.max(einer, anderer) > HOECHSTENS_FACH * Math.min(einer, anderer);

function stufenBelegenDasDoppelte(eine, andere) {
  const [kleinere, groessere] = eine.von <= andere.von ? [eine, andere] : [andere, eine];
  return groessere.von >= HOECHSTENS_FACH * kleinere.bis;
}

function vergleicheDauer(imTest, inProduktion) {
  const maengel = [imTest === undefined && NICHT_IM_TEST, inProduktion === undefined && ZU_WENIGE].filter(Boolean);
  if (maengel.length > 0) return { weichtAb: false, text: maengel.join(", ") };
  const abweichend = [
    mehrAlsDasDoppelte(imTest.durchschnitt, inProduktion.durchschnitt) && "Durchschnitt",
    stufenBelegenDasDoppelte(imTest.p95, inProduktion.p95) && "p95",
  ].filter(Boolean);
  return { weichtAb: abweichend.length > 0, text: abweichend.length > 0 ? `weicht ab (${abweichend.join(", ")})` : "" };
}

const alsMs = (ms) => `${Math.round(ms)} ms`;
const durchschnittZelle = (dauer) => (dauer === undefined ? OHNE_WERT : alsMs(dauer.durchschnitt));

function p95Zelle(dauer) {
  if (dauer === undefined) return OHNE_WERT;
  const { von, ms } = dauer.p95;
  return ms === undefined ? `über ${von} ms` : alsMs(ms);
}

function vergleichsTabelle({ labels, nurImTestGemessene }, imTest, inProduktion) {
  const zeilen = [...new Map([...(nurImTestGemessene ? [] : inProduktion), ...imTest])].map(([name, { labels: gruppe }]) => {
    const test = imTest.get(name);
    const gemessen = inProduktion.get(name);
    const produktion = gemessen?.anzahl >= MINDEST_MESSUNGEN ? gemessen : undefined;
    const { weichtAb, text } = vergleicheDauer(test, produktion);
    const benennung = Object.keys(labels).map((label) => alsText(gruppe[label] ?? OHNE_WERT));
    return { weichtAb, zellen: [...benennung, durchschnittZelle(test), durchschnittZelle(produktion), p95Zelle(test), p95Zelle(produktion), text] };
  });
  const nachNamen = zeilen.toSorted((eine, andere) => eine.zellen.join().localeCompare(andere.zellen.join(), "de"));
  const abweichendeZuerst = [true, false].flatMap((weichtAb) => nachNamen.filter((zeile) => zeile.weichtAb === weichtAb));
  return tabelle([...Object.values(labels), ...WERTSPALTEN], abweichendeZuerst.map(({ weichtAb, zellen }) => (weichtAb ? hervorgehoben(zellen) : zellen)));
}

const grundVon = (fehler) => fehler.text ?? fehler.message;
const aufSchritt = (runde, sekunden) => runde(sekunden / SCHRITT_S) * SCHRITT_S;

async function vergleiche(vergleich, zugang, { beginnMs, endeMs }) {
  const testEndeS = aufSchritt(Math.ceil, endeMs / MS_JE_S + SENDEVERZUG_S);
  const test = { zeitpunktS: testEndeS, fensterS: testEndeS - Math.floor(beginnMs / MS_JE_S) };
  const produktion = { zeitpunktS: aufSchritt(Math.floor, Date.now() / MS_JE_S), fensterS: vergleich.produktion.fensterS };
  const seiten = await Promise.allSettled([
    leseDauern({ ...zugang, quelle: METRIK_STAGING }, vergleich, test),
    leseDauern({ ...zugang, quelle: METRIK_PRODUKTION }, vergleich, produktion),
  ]);
  const gruende = seiten.filter(({ status }) => status === "rejected").map(({ reason }) => grundVon(reason));
  if (gruende.length > 0) throw new Error(gruende.join(" | "));
  return vergleichsTabelle(vergleich, ...seiten.map(({ value }) => value));
}

function einleitung({ art, zeitfenster: { beginnMs, endeMs } }) {
  const [beginn, ende] = [beginnMs, endeMs].map((ms) => UHRZEIT_FORMAT.format(ms));
  return `Test: \`${art}\` am ${TAG_FORMAT.format(beginnMs)} von ${beginn} bis ${ende} Uhr UTC. p95 ist aus Stufen geschätzt.`;
}

async function teilblock(vergleich, umgebung, zeitfenster) {
  const ueberschrift = `#### ${vergleich.ueberschrift}`;
  try {
    const zugang = { ...leseZugaenge(umgebung, METRIK_ZUGAENGE), abfrage: fetch };
    return [ueberschrift, `Produktion: die letzten ${vergleich.produktion.text}.`, await vergleiche(vergleich, zugang, zeitfenster)].join("\n\n");
  } catch (fehler) {
    return `${ueberschrift}\n\nDer Abgleich ${vergleich.name} fehlt: ${alsText(grundVon(fehler))}`;
  }
}

export async function abgleichsblock(gemessen, umgebung) {
  const ueberschrift = "### Abgleich mit der Produktion";
  const messung = gemessen.findLast(({ zeitfenster }) => zeitfenster !== undefined);
  if (messung === undefined) return `${ueberschrift}\n\nDer Abgleich fehlt: Keine Art der Reihe hat ein Ergebnis mit Zeitfenster.`;
  const teile = await Promise.all([ANBIETER, ROUTEN].map((vergleich) => teilblock(vergleich, umgebung, messung.zeitfenster)));
  return [ueberschrift, einleitung(messung), ...teile].join("\n\n");
}
