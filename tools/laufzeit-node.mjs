const STRICH = "- ";
const KOLON = ": ";
const BLOCK_ANZEIGER = "|>";
const ANKER_ZEICHEN = "&*!";
const ANFUEHRUNG = "\"'";
const FLUSS_ANFANG = "[{,";
const ZIFFERN = "0123456789";
const ID_ZEICHEN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
const NODE_SCHLUESSEL = "node-version:";
const NODE_WORT = "node-version";
const OBEN = "oben";
const AKTION_PFAD = ".github/actions/node-npm-ci/action.yml";
const AKTION_USES = "./.github/actions/node-npm-ci";
const SETUP_NODE = "actions/setup-node@";
const RENDER_SCHLUESSEL = "- key: NODE_VERSION";
export const UNBEKANNT_STELLE = "unbekannt";

function ohneStrich(text) {
  let rest = text;
  while (rest.startsWith(STRICH)) rest = rest.slice(STRICH.length).trimStart();
  return rest;
}

function wertVon(rest) {
  if (rest.startsWith("[") || rest.startsWith("{")) return rest;
  const stelle = rest.indexOf(KOLON);
  if (stelle >= 0) return rest.slice(stelle + KOLON.length).trim();
  return rest.endsWith(":") ? "" : rest;
}

function beginntMit(wert, zeichen) {
  return wert !== "" && zeichen.includes(wert[0]);
}

function bleibtOffen(wert) {
  return beginntMit(wert, ANFUEHRUNG) && !(wert.length > 1 && wert.endsWith(wert[0]));
}

function sperrtFolgezeilen(rest, wert) {
  return rest.startsWith("run:") || beginntMit(wert, BLOCK_ANZEIGER) || bleibtOffen(wert);
}

function haengtAn(letzte, einzug) {
  return letzte !== undefined && letzte.hatWert && einzug > letzte.schluessel;
}

export function lesbareZeilen(text) {
  const zeilen = [];
  let sperre = -1;
  for (const roh of String(text ?? "").split("\n")) {
    const inhalt = roh.trim();
    const einzug = roh.trimEnd().length - inhalt.length;
    if (inhalt === "" || inhalt.startsWith("#")) continue;
    if (sperre >= 0 && einzug > sperre) continue;
    sperre = -1;
    if (haengtAn(zeilen.at(-1), einzug)) {
      zeilen.at(-1).text += ` ${inhalt}`;
      continue;
    }
    const rest = ohneStrich(inhalt);
    const wert = wertVon(rest);
    const schluessel = einzug + inhalt.length - rest.length;
    if (sperrtFolgezeilen(rest, wert)) sperre = schluessel;
    if (!rest.startsWith("run:")) zeilen.push({ einzug, text: inhalt, schluessel, hatWert: wert !== "" });
  }
  return zeilen;
}

function uebersprungen(text, anfang) {
  return text.indexOf(text[anfang], anfang + 1);
}

function wertAnfang(text, stelle) {
  const zeichen = text[stelle];
  return FLUSS_ANFANG.includes(zeichen) || (zeichen === ":" && text[stelle + 1] === " ");
}

function flussUnsicher(text) {
  let anfang = true;
  let stelle = 0;
  while (stelle < text.length) {
    const zeichen = text[stelle];
    if (anfang && ANKER_ZEICHEN.includes(zeichen)) return true;
    const quote = anfang && ANFUEHRUNG.includes(zeichen);
    if (quote && uebersprungen(text, stelle) < 0) return true;
    stelle = quote ? uebersprungen(text, stelle) + 1 : stelle + 1;
    anfang = zeichen === " " ? anfang : !quote && wertAnfang(text, stelle - 1);
  }
  return false;
}

function flussOffen(wert) {
  const schluss = wert.startsWith("[") ? "]" : "}";
  return beginntMit(wert, "[{") && (!wert.endsWith(schluss) || flussUnsicher(wert));
}

function zeileUnsicher({ einzug, text }, index) {
  const rest = ohneStrich(text);
  const wert = wertVon(rest);
  const neuesDokument = index > 0 && einzug === 0 && text.startsWith("---");
  return neuesDokument || rest.startsWith("<<:") || beginntMit(wert, ANKER_ZEICHEN) || flussOffen(wert);
}

function istId(text) {
  const name = text.slice(0, -1);
  return text.endsWith(":") && name !== "" && [...name].every((zeichen) => ID_ZEICHEN.includes(zeichen));
}

function jobGruppen(zeilen) {
  const start = zeilen.findIndex(({ einzug, text }) => einzug === 0 && text === "jobs:");
  if (start < 0) return null;
  const ende = zeilen.findIndex((zeile, index) => index > start && zeile.einzug === 0);
  const bis = ende < 0 ? zeilen.length : ende;
  const kinder = zeilen.slice(start + 1, bis);
  if (kinder.length === 0) return null;
  const gruppen = new Map([[OBEN, [...zeilen.slice(0, start), ...zeilen.slice(bis)]]]);
  let aktuell;
  for (const zeile of kinder) {
    if (zeile.einzug <= kinder[0].einzug) {
      if (zeile.einzug < kinder[0].einzug || !istId(zeile.text) || gruppen.has(zeile.text)) return null;
      aktuell = [];
      gruppen.set(zeile.text, aktuell);
    }
    aktuell.push(zeile);
  }
  return gruppen;
}

function tieferNach(zeilen, index) {
  const tiefer = [];
  for (const zeile of zeilen.slice(index + 1)) {
    if (zeile.einzug <= zeilen[index].einzug) break;
    tiefer.push(zeile);
  }
  return tiefer;
}

function entquoten(roh) {
  const wert = roh.trim();
  return beginntMit(wert, ANFUEHRUNG) ? wert.slice(1) : wert;
}

function fuehrendeZahl(text) {
  if (!beginntMit(text, ZIFFERN)) return "";
  let ende = 0;
  while (ende < text.length && (ZIFFERN.includes(text[ende]) || text[ende] === ".")) ende += 1;
  return text.slice(0, ende);
}

function versionStelle(roh) {
  const zahl = fuehrendeZahl(entquoten(roh));
  return zahl === "" ? `${UNBEKANNT_STELLE}:${roh}` : zahl;
}

function vorgabeNach(zeilen, index) {
  const vorgabe = tieferNach(zeilen, index).find(({ text }) => text.startsWith("default:"));
  return vorgabe === undefined ? undefined : versionStelle(wertVon(vorgabe.text));
}

export function vorgabeVon(text) {
  const zeilen = lesbareZeilen(text);
  const start = zeilen.findIndex((zeile) => zeile.einzug > 0 && ohneStrich(zeile.text) === NODE_SCHLUESSEL);
  return start < 0 ? undefined : vorgabeNach(zeilen, start);
}

function schluesselStellen(zeilen, index, wert) {
  if (wert === "") return [vorgabeNach(zeilen, index) ?? `${UNBEKANNT_STELLE}:leer`];
  if (wert.startsWith("[") && wert.endsWith("]")) return wert.slice(1, -1).split(",").map(versionStelle);
  return [versionStelle(wert)];
}

function schrittBlock(zeilen, index) {
  const dahinter = zeilen.slice(0, index + 1).findLastIndex((zeile) => zeile.text.startsWith(STRICH) && zeile.einzug <= zeilen[index].einzug);
  const start = dahinter < 0 ? index : dahinter;
  const ende = zeilen.findIndex((zeile, nr) => nr > start && zeile.einzug <= zeilen[start].einzug);
  return zeilen.slice(start, ende < 0 ? zeilen.length : ende);
}

function usesStellen(zeilen, index, { wert, vorgabe }) {
  const [ziel] = wert.split(" ");
  const istAktion = ziel === AKTION_USES;
  if (!istAktion && !ziel.startsWith(SETUP_NODE)) return [];
  if (schrittBlock(zeilen, index).some(({ text }) => text.includes(NODE_WORT))) return [];
  return [istAktion ? vorgabe : `${UNBEKANNT_STELLE}:setup-node`];
}

function zeilenStellen(zeilen, index, vorgabe) {
  const { text } = zeilen[index];
  const rest = ohneStrich(text);
  const wert = wertVon(rest);
  if (rest.startsWith(NODE_SCHLUESSEL)) return schluesselStellen(zeilen, index, wert);
  if (text.includes(NODE_WORT)) return [`${UNBEKANNT_STELLE}:${text}`];
  if (rest.startsWith("container:") || rest.startsWith("image:")) return wert === "" ? [] : [`${UNBEKANNT_STELLE}:${wert}`];
  return rest.startsWith("uses:") ? usesStellen(zeilen, index, { wert, vorgabe }) : [];
}

function stellenVon(zeilen, vorgabe) {
  return zeilen.flatMap((zeile, index) => zeilenStellen(zeilen, index, vorgabe));
}

function dateiSeite(text, { pfad, vorgabe }) {
  const zeilen = lesbareZeilen(text);
  const inhalt = zeilen.map((zeile) => `${zeile.einzug}:${zeile.text}`).join("\n");
  if (zeilen.length === 0) return { gesamt: false, inhalt, karte: new Map() };
  const gruppen = pfad.startsWith(".github/actions/") ? new Map([[OBEN, zeilen]]) : jobGruppen(zeilen);
  const gesamt = gruppen === null || zeilen.some(zeileUnsicher);
  const karte = gesamt ? new Map() : new Map([...gruppen].map(([name, teil]) => [`${pfad}#${name}`, stellenVon(teil, vorgabe)]));
  return { gesamt, inhalt, karte };
}

function hauptDavon(stelle) {
  return stelle.split(".")[0];
}

function hatLaufzeit(stellen, laufzeit) {
  return stellen.some((stelle) => hauptDavon(stelle) === laufzeit);
}

function andereHaupt(stellen, laufzeit) {
  return stellen.filter((stelle) => hauptDavon(stelle) !== laufzeit);
}

function signatur(stellen) {
  return stellen.toSorted().join("\n");
}

function tragendeStellen(alt, neu, laufzeit) {
  const gleicherJob = [...alt].filter(([name, stellen]) => neu.has(name) && hatLaufzeit(stellen, laufzeit) && signatur(stellen) !== signatur(neu.get(name)));
  const verloren = [...alt].some(([name, stellen]) => hatLaufzeit(stellen, laufzeit) && !hatLaufzeit(neu.get(name) ?? [], laufzeit));
  const neueJobs = verloren ? [...neu].filter(([name]) => !alt.has(name)) : [];
  return [...gleicherJob.map(([name]) => neu.get(name)), ...neueJobs.map(([, stellen]) => stellen)].flatMap((stellen) => andereHaupt(stellen, laufzeit));
}

function einmaligSortiert(werte) {
  return [...new Set(werte)].toSorted().join(" ");
}

function laufzeitStaende(karte, laufzeit) {
  return einmaligSortiert([...karte.values()].flat().filter((stelle) => hatLaufzeit([stelle], laufzeit)));
}

function innerhalbLaufzeit(alt, neu, laufzeit) {
  const [vorher, nachher] = [laufzeitStaende(alt, laufzeit), laufzeitStaende(neu, laufzeit)];
  const gleichViele = vorher.split(" ").length === nachher.split(" ").length;
  return vorher !== "" && nachher !== "" && vorher !== nachher && gleichViele ? [{ alt: vorher, neu: nachher }] : [];
}

export function workflowLaufzeit({ pfade, basis, kopf, lesen, laufzeit }) {
  const vorgaben = [basis, kopf].map((stand) => vorgabeVon(lesen(stand, AKTION_PFAD)) ?? laufzeit);
  const [alt, neu] = [new Map(), new Map()];
  let unsicherGeaendert = false;
  for (const pfad of pfade) {
    const seiten = [basis, kopf].map((stand, nr) => dateiSeite(lesen(stand, pfad), { pfad, vorgabe: vorgaben[nr] }));
    if (seiten.some(({ gesamt }) => gesamt)) unsicherGeaendert ||= seiten[0].inhalt !== seiten[1].inhalt;
    else {
      for (const [name, stellen] of seiten[0].karte) alt.set(name, stellen);
      for (const [name, stellen] of seiten[1].karte) neu.set(name, stellen);
    }
  }
  const tragende = tragendeStellen(alt, neu, laufzeit);
  const zahlen = einmaligSortiert(tragende.filter((stelle) => beginntMit(stelle, ZIFFERN)).map(hauptDavon));
  const wechsel = unsicherGeaendert || tragende.length > 0 ? [{ alt: laufzeit, neu: zahlen || UNBEKANNT_STELLE }] : [];
  return [...wechsel, ...innerhalbLaufzeit(alt, neu, laufzeit)];
}

export function hauptVon(text) {
  const rein = String(text ?? "").trim();
  return fuehrendeZahl(rein.startsWith("v") ? rein.slice(1) : rein).split(".")[0];
}

export function laufzeitHaupt(nvmrc) {
  return hauptVon(nvmrc) || undefined;
}

function renderStand(text) {
  const zeilen = lesbareZeilen(text);
  const start = zeilen.findIndex((zeile) => zeile.text === RENDER_SCHLUESSEL);
  if (start < 0) return undefined;
  const wert = tieferNach(zeilen, start).find((zeile) => zeile.text.startsWith("value:"));
  const stelle = wert === undefined ? UNBEKANNT_STELLE : versionStelle(wertVon(wert.text));
  return stelle.startsWith(UNBEKANNT_STELLE) ? UNBEKANNT_STELLE : stelle;
}

export function renderAenderung(vorher, nachher, laufzeit) {
  const [alt, neu] = [renderStand(vorher), renderStand(nachher)];
  const passt = (stand) => stand === undefined || (laufzeit !== undefined && hauptVon(stand) === laufzeit);
  if (alt === neu || (passt(alt) && passt(neu))) return { pakete: [], node: [] };
  return { pakete: [], node: [{ alt: alt ?? laufzeit ?? "", neu: neu ?? laufzeit ?? UNBEKANNT_STELLE }] };
}
