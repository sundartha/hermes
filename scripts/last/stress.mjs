import { ersterEngpass, gerissenerStau, GRENZEN, STAU_SCHLUESSEL } from "./engpass.mjs";
import { anbieterWartezeitMs } from "./ergebnis.js";
import { EVENTLOOP_METRIK, fensterSeit, leseEndwertWennGemeldet, leseHoechstwert, leseHoechstwertWennGemeldet } from "./metrik.mjs";
import { gueltigkeit } from "./ressourcen.mjs";
import { bewerteLauf } from "./schwellen.mjs";

const STUFE_KLEIN = 5;
const STUFE_ZWEITE = 10;
const STUFE_START = 20;
const STUFE_SCHRITT = 10;
const STUFE_ENDE = 100;
const GROSSE_STUFEN = Array.from({ length: (STUFE_ENDE - STUFE_START) / STUFE_SCHRITT + 1 }, (leer, nummer) => STUFE_START + nummer * STUFE_SCHRITT);
const STUFEN = Object.freeze([STUFE_KLEIN, STUFE_ZWEITE, ...GROSSE_STUFEN]);
const METRIKEN = Object.freeze([
  ["eventloopP99Ms", EVENTLOOP_METRIK],
  ["dbPoolWartend", "hermes_db_pool_waiting"],
  ["warteschlangeAlterS", "hermes_queue_oldest_age_seconds"],
]);
const STAU_METRIKEN = METRIKEN.filter(([schluessel]) => STAU_SCHLUESSEL.includes(schluessel));
const STUFENART_UEBERLAST = "ueberlast";
const STUFENART_ERHOLUNG = "erholung";
const GRUND_OHNE_ENDSTATUS = "anrufe_ohne_endstatus";
const STUFENART_TEXT = Object.freeze({ [STUFENART_UEBERLAST]: "Überlast", [STUFENART_ERHOLUNG]: "Erholung" });

async function leseWerte(metriken, lies) {
  return Object.fromEntries(await Promise.all(metriken.map(async ([schluessel, name]) => [schluessel, await lies(name)])));
}

function hoechsterAnteilVonHermes(routen, wartezeiten) {
  const bewertet = (routen ?? []).filter((route) => route.budgetMs !== null);
  return Math.max(...bewertet.map((route) => Math.max(0, route.istMs - anbieterWartezeitMs(route.name, wartezeiten))));
}

async function messeStufe({ rate, nummer, leseHoechst, fuehreAus, k6Befehl, konfiguration, jetztMs, zugang }) {
  const beginn = jetztMs();
  const ergebnis = await fuehreAus(k6Befehl, { ...konfiguration, rate, aufrufkennung: `${beginn}-${nummer}-${rate}` });
  const fensterS = fensterSeit(beginn, jetztMs());
  const urteil = bewerteLauf(ergebnis);
  const { ressourcen } = ergebnis;
  const punkt = {
    anrufeJeMinute: rate,
    kundenwege: ergebnis.kundenwege,
    fehlerquoteProzent: ergebnis.fehlerquoteProzent,
    httpP95Ms: hoechsterAnteilVonHermes(ergebnis.routen, konfiguration.wartezeiten),
    ...(await leseWerte(METRIKEN, (name) => leseHoechst(zugang, name, fensterS))),
    ersatzCpuHoechstProzent: ressourcen.ersatz.cpuProzent.hoechst ?? null,
    schwellen: urteil.gruende,
    ressourcen,
  };
  return { ergebnis, urteil, punkt };
}

async function steigereBisZumRiss(umgebung) {
  const stufen = [];
  for (const rate of STUFEN) {
    const stufe = await messeStufe({ ...umgebung, rate, nummer: stufen.length, leseHoechst: leseHoechstwert });
    stufen.push(stufe);
    const engpass = ersterEngpass([stufe.punkt], GRENZEN);
    if (engpass !== undefined || !stufe.urteil.gruen) return { stufen, engpass, gehalten: stufen.slice(0, -1) };
  }
  return { stufen, engpass: undefined, gehalten: stufen };
}

async function messeErholung(umgebung) {
  const stufe = await messeStufe({ ...umgebung, rate: STUFE_KLEIN });
  const amEnde = await leseWerte(STAU_METRIKEN, (name) => leseEndwertWennGemeldet(umgebung.zugang, name));
  const gruende = [...stufe.urteil.gruende, ...gerissenerStau(amEnde, GRENZEN)];
  const endwerte = Object.fromEntries(Object.entries(amEnde).map(([schluessel, wert]) => [`${schluessel}AmEnde`, wert]));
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

function gueltigkeitAllerStufen(stufen) {
  const ungueltige = stufen.filter(({ ergebnis }) => !ergebnis.gueltig);
  return gueltigkeit(
    ungueltige.map(({ ergebnis, punkt }) => {
      const zusatz = STUFENART_TEXT[punkt.stufenart];
      return `Stufe ${punkt.anrufeJeMinute}${zusatz === undefined ? "" : ` (${zusatz})`}: ${ergebnis.grund}`;
    }),
  );
}

function mitFortlaufendemBestand(fuehreAus) {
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
  const { stufen, engpass, gehalten } = await steigereBisZumRiss(umgebung);
  const nachDemRiss = { ...umgebung, leseHoechst: leseHoechstwertWennGemeldet };
  const ueberlastRate = STUFEN[stufen.length] ?? STUFE_ENDE;
  const { ergebnis: unterUeberlast, punkt } = await messeStufe({
    ...nachDemRiss,
    konfiguration: { ...umgebung.konfiguration, belege: true },
    rate: ueberlastRate,
    nummer: stufen.length,
  });
  const { gruende, ...letzteStufe } = await messeErholung({ ...nachDemRiss, nummer: stufen.length + 1 });
  const erholung = urteileUeberErholung(gruende, await zaehleOhneEndstatus(umgebung, unterUeberlast.anrufe));
  const alle = [...stufen, { ergebnis: unterUeberlast, punkt: { ...punkt, stufenart: STUFENART_UEBERLAST } }, letzteStufe];
  return {
    ergebnis: { ...stufen[0].ergebnis, ...gueltigkeitAllerStufen(alle) },
    urteil: urteileUeberLauf(stufen[0].urteil, erholung),
    kurve: alle.map((stufe) => stufe.punkt),
    engpass,
    hoechsteStufeOhneEngpass: gehalten.at(-1)?.punkt.anrufeJeMinute ?? null,
    ueberlast: {
      anrufeJeMinute: ueberlastRate,
      fehlerquoteProzent: unterUeberlast.fehlerquoteProzent ?? null,
      verloreneAnrufe: unterUeberlast.verloreneAnrufe ?? null,
    },
    erholung,
  };
}

export function letzteAnsteigendeStufe(kurve) {
  return kurve.findLast((punkt) => punkt.stufenart === undefined);
}

function beschreibeGrenze({ kurve, engpass }) {
  if (engpass !== undefined) {
    return `Erster Engpass: ${engpass.groesse} bei ${engpass.stufe} Anrufen je Minute (Wert ${engpass.wert}, Grenze ${engpass.grenze})`;
  }
  const letzte = letzteAnsteigendeStufe(kurve);
  if (letzte.schwellen.length > 0) return `Schwelle gerissen bei ${letzte.anrufeJeMinute} Anrufen je Minute: ${letzte.schwellen.join(", ")}`;
  return `Kein Engpass bis ${letzte.anrufeJeMinute} Anrufe je Minute`;
}

function beschreibeUeberlast({ anrufeJeMinute, fehlerquoteProzent, verloreneAnrufe }) {
  const fehlerquote = fehlerquoteProzent === null ? "nicht messbar" : `${fehlerquoteProzent} %`;
  return `Überlast mit ${anrufeJeMinute} Anrufen je Minute: Fehlerquote ${fehlerquote}, verlorene Anrufe ${verloreneAnrufe ?? "nicht messbar"}`;
}

export function fasseZusammen(lauf) {
  const { hoechsteStufeOhneEngpass, ueberlast, erholung } = lauf;
  return [
    beschreibeGrenze(lauf),
    `Höchste Stufe ohne Engpass: ${hoechsteStufeOhneEngpass ?? "keine"}`,
    beschreibeUeberlast(ueberlast),
    `Anrufe der Überlaststufe ohne Endstatus: ${erholung.anrufeOhneEndstatus}`,
    erholung.erholt ? "Erholt: ja" : `Erholt: nein (${erholung.gruende.join(", ")})`,
  ].join("\n\n");
}
