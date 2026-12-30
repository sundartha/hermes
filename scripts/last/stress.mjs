import { beurteileAnstieg, GRENZEN, gruendeFuerStau, STUFENART_UEBERLAST } from "./engpass.mjs";
import { anbieterWartezeitMs } from "./ergebnis.js";
import { gueltigkeit } from "./ressourcen.mjs";
import { bewerteLauf } from "./schwellen.mjs";

const STUFE_KLEIN = 5;
const STUFE_ZWEITE = 10;
const STUFE_START = 20;
const STUFE_SCHRITT = 10;
const STUFE_ENDE = 100;
const GROSSE_STUFEN = Array.from({ length: (STUFE_ENDE - STUFE_START) / STUFE_SCHRITT + 1 }, (leer, nummer) => STUFE_START + nummer * STUFE_SCHRITT);
const STUFEN = Object.freeze([STUFE_KLEIN, STUFE_ZWEITE, ...GROSSE_STUFEN]);
const STUFENART_ERHOLUNG = "erholung";
const GRUND_OHNE_ENDSTATUS = "anrufe_ohne_endstatus";
const STUFENART_TEXT = Object.freeze({ [STUFENART_UEBERLAST]: "Überlast", [STUFENART_ERHOLUNG]: "Erholung" });

function hoechsterAnteilVonHermes(routen, konfiguration) {
  const bewertet = (routen ?? []).filter((route) => route.budgetMs !== null);
  return Math.max(...bewertet.map((route) => Math.max(0, route.istMs - anbieterWartezeitMs(route.name, konfiguration))));
}

export async function messeStufe({ rate, nummer, fuehreAus, k6Befehl, konfiguration, jetztMs }) {
  const ergebnis = await fuehreAus(k6Befehl, { ...konfiguration, rate, aufrufkennung: `${jetztMs()}-${nummer}-${rate}` });
  const urteil = bewerteLauf(ergebnis);
  const { ressourcen } = ergebnis;
  const punkt = {
    anrufeJeMinute: rate,
    kundenwege: ergebnis.kundenwege,
    fehlerquoteProzent: ergebnis.fehlerquoteProzent,
    httpP95Ms: hoechsterAnteilVonHermes(ergebnis.routen, konfiguration),
    eventloopP99Ms: ressourcen.server.eventloopP99Ms.hoechst ?? null,
    dbPoolWartend: ressourcen.server.dbPoolWartend.hoechst ?? null,
    warteschlangeAlterS: ressourcen.server.warteschlangeAlterS.hoechst ?? null,
    abgelehnteAnrufe: ergebnis.abgelehnt,
    ersatzCpuHoechstProzent: ressourcen.ersatz.cpuProzent.hoechst ?? null,
    schwellen: urteil.gruende,
    ressourcen,
  };
  return { ergebnis, urteil, punkt };
}

async function steigereBisZumVersagen(umgebung) {
  const stufen = [];
  for (const rate of STUFEN) {
    const stufe = await messeStufe({ ...umgebung, rate, nummer: stufen.length });
    stufen.push(stufe);
    const { versagen, versagenNichtGemessen } = beurteileAnstieg([stufe.punkt], GRENZEN);
    if (versagen !== undefined || versagenNichtGemessen !== undefined) break;
  }
  return stufen;
}

async function messeErholung(umgebung) {
  const stufe = await messeStufe({ ...umgebung, rate: STUFE_KLEIN });
  const { dbPoolWartendAmEnde, warteschlangeAlterSAmEnde } = stufe.punkt.ressourcen.server;
  const gruende = [...stufe.urteil.gruende, ...gruendeFuerStau({ dbPoolWartend: dbPoolWartendAmEnde, warteschlangeAlterS: warteschlangeAlterSAmEnde }, GRENZEN)];
  const endwerte = { dbPoolWartendAmEnde: dbPoolWartendAmEnde.wert ?? null, warteschlangeAlterSAmEnde: warteschlangeAlterSAmEnde.wert ?? null };
  return {
    ergebnis: stufe.ergebnis,
    punkt: { ...stufe.punkt, ...endwerte, stufenart: STUFENART_ERHOLUNG },
    gruende,
  };
}

async function zaehleErledigte({ fuehreAus, k6Befehl, konfiguration }, nachschau) {
  try {
    const { nachschauErledigt } = await fuehreAus(k6Befehl, { ...konfiguration, nachschau });
    return nachschauErledigt;
  } catch (fehler) {
    process.stderr.write(`Nachschau gescheitert, alle offenen Anrufe zählen als ohne Endstatus: ${fehler.message}\n`);
    return 0;
  }
}

async function zaehleOhneEndstatus(umgebung, anrufe) {
  const offene = anrufe.filter((beleg) => beleg.status === null);
  if (offene.length === 0) return 0;
  const nachschau = offene.map(({ kunde, beginn, angenommen }) => ({ kunde, beginn, angenommen }));
  return offene.length - (await zaehleErledigte(umgebung, nachschau));
}

function urteileUeberErholung(gruendeDerStufe, anrufeOhneEndstatus) {
  const gruende = anrufeOhneEndstatus > 0 ? [...gruendeDerStufe, GRUND_OHNE_ENDSTATUS] : gruendeDerStufe;
  return { erholt: gruende.length === 0, gruende, anrufeOhneEndstatus };
}

function urteileUeberLauf(ersteStufe, erholung) {
  const gruende = [...ersteStufe.gruende, ...erholung.gruende.map((grund) => `nicht_erholt:${grund}`)];
  return { gruen: gruende.length === 0, gruende };
}

export function gueltigkeitAllerStufen(stufen) {
  const ungueltige = stufen.filter(({ ergebnis }) => !ergebnis.gueltig);
  return gueltigkeit(
    ungueltige.map(({ ergebnis, punkt }) => {
      const zusatz = STUFENART_TEXT[punkt.stufenart];
      return `Stufe ${punkt.anrufeJeMinute}${zusatz === undefined ? "" : ` (${zusatz})`}: ${ergebnis.grund}`;
    }),
  );
}

export function mitFortlaufendemBestand(fuehreAus) {
  let verbraucht = 0;
  return async (befehl, konfiguration) => {
    const { bestandskunden } = konfiguration;
    const ergebnis = await fuehreAus(befehl, { ...konfiguration, bestandskunden: { ...bestandskunden, start: bestandskunden.start + verbraucht } });
    verbraucht += ergebnis.kundenwege?.bestandskunden ?? 0;
    return ergebnis;
  };
}

export async function laufeStufen(optionen) {
  const umgebung = { ...optionen, fuehreAus: mitFortlaufendemBestand(optionen.fuehreAus) };
  const stufen = await steigereBisZumVersagen(umgebung);
  const ueberlastRate = stufen.at(-1).punkt.anrufeJeMinute;
  const { ergebnis: unterUeberlast, punkt } = await messeStufe({
    ...umgebung,
    konfiguration: { ...umgebung.konfiguration, belege: true },
    rate: ueberlastRate,
    nummer: stufen.length,
  });
  const { gruende, ...letzteStufe } = await messeErholung({ ...umgebung, nummer: stufen.length + 1 });
  const erholung = urteileUeberErholung(gruende, await zaehleOhneEndstatus(umgebung, unterUeberlast.anrufe));
  const alle = [...stufen, { ergebnis: unterUeberlast, punkt: { ...punkt, stufenart: STUFENART_UEBERLAST } }, letzteStufe];
  const kurve = alle.map((stufe) => stufe.punkt);
  return {
    ergebnis: { ...stufen[0].ergebnis, ...gueltigkeitAllerStufen(alle) },
    urteil: urteileUeberLauf(stufen[0].urteil, erholung),
    kurve,
    ...beurteileAnstieg(kurve, GRENZEN),
    ueberlast: {
      anrufeJeMinute: ueberlastRate,
      fehlerquoteProzent: unterUeberlast.fehlerquoteProzent ?? null,
      verloreneAnrufe: unterUeberlast.verloreneAnrufe ?? null,
    },
    erholung,
  };
}

function letzteAnsteigendeStufe(kurve) {
  return kurve.findLast((punkt) => punkt.stufenart === undefined);
}

export function stufeDerErstenGrenze({ kurve, ersteGrenze }) {
  return kurve.find((punkt) => punkt.anrufeJeMinute === ersteGrenze?.stufe) ?? letzteAnsteigendeStufe(kurve);
}

function beschreibeGrenze({ ersteGrenze, luecken }, letzteStufe) {
  if (ersteGrenze !== undefined) return `Erste Grenze bei ${ersteGrenze.stufe} Anrufen je Minute: ${ersteGrenze.gruende.join(", ")}`;
  return `${luecken.length === 0 ? "Keine" : "Keine gemessene"} Grenze gerissen bis ${letzteStufe} Anrufe je Minute`;
}

function beschreibeVersagen({ versagen, versagenNichtGemessen }, letzteStufe) {
  if (versagen !== undefined) return `Versagen bei ${versagen.stufe} Anrufen je Minute: ${versagen.gruende.join(", ")}`;
  if (versagenNichtGemessen === undefined) return `Kein Versagen bis ${letzteStufe} Anrufe je Minute`;
  const { stufe } = versagenNichtGemessen;
  return `Bei ${stufe} Anrufen je Minute ist nicht gemessen, ob Anrufe scheiterten.${stufe === STUFE_ENDE ? "" : " Die Last stieg deshalb nicht weiter."}`;
}

function beschreibeLuecke({ stufe, gruende }) {
  return `Bei ${stufe} Anrufen je Minute nicht gemessen: ${gruende.join(", ")}`;
}

function beschreibeUeberlast({ anrufeJeMinute, fehlerquoteProzent, verloreneAnrufe }) {
  const fehlerquote = fehlerquoteProzent === null ? "nicht messbar" : `${fehlerquoteProzent} %`;
  return `Überlast mit ${anrufeJeMinute} Anrufen je Minute: Fehlerquote ${fehlerquote}, verlorene Anrufe ${verloreneAnrufe ?? "nicht messbar"}`;
}

export function fasseZusammen(lauf) {
  const { kurve, luecken, hoechsteStufeOhneEngpass, ueberlast, erholung } = lauf;
  const { anrufeJeMinute: letzteStufe } = letzteAnsteigendeStufe(kurve);
  return [
    beschreibeGrenze(lauf, letzteStufe),
    beschreibeVersagen(lauf, letzteStufe),
    ...luecken.map(beschreibeLuecke),
    `Höchste Stufe ohne Engpass: ${hoechsteStufeOhneEngpass ?? "keine"}`,
    beschreibeUeberlast(ueberlast),
    `Anrufe der Überlaststufe ohne Endstatus: ${erholung.anrufeOhneEndstatus}`,
    erholung.erholt ? "Erholt: ja" : `Erholt: nein (${erholung.gruende.join(", ")})`,
  ].join("\n\n");
}
