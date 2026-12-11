import http from "node:http";

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_ERROR = 500;
const KENNZEICHEN_DER_UEBERSETZUNG = "Hermes · Call";
const PLATZHALTER = /\{[^}]+\}/g;

export const ANTWORT = Object.freeze({
  GUELTIG: "gueltig",
  SCHLUESSEL_FEHLT: "schluesselFehlt",
  PLATZHALTER_FEHLT: "platzhalterFehlt",
  KEIN_TEXT: "keinText",
  FEHLER: "fehler",
  SCHWEIGT: "schweigt",
});

export const uebersetzt = (schluessel, anfrageNummer) => `«Ü${String(anfrageNummer)}» ${schluessel}`;

export const platzhalterIn = (text) => [...text.matchAll(PLATZHALTER)].map(([treffer]) => treffer).sort();

const KLAMMER_ZU = Object.freeze({ "[": "]", "{": "}" });

function ende(text, beginn) {
  const stapel = [];
  let inText = false;
  for (let stelle = beginn; stelle < text.length; stelle += 1) {
    const zeichen = text[stelle];
    if (inText) {
      if (zeichen === "\\") stelle += 1;
      else if (zeichen === '"') inText = false;
    } else if (zeichen === '"') inText = true;
    else if (KLAMMER_ZU[zeichen]) stapel.push(KLAMMER_ZU[zeichen]);
    else if (zeichen === stapel.at(-1)) {
      stapel.pop();
      if (stapel.length === 0) return stelle;
    }
  }
  return -1;
}

function jsonTeileIn(text) {
  const teile = [];
  for (let stelle = 0; stelle < text.length; stelle += 1) {
    if (!KLAMMER_ZU[text[stelle]]) continue;
    const schluss = ende(text, stelle);
    if (schluss < 0) continue;
    try {
      teile.push(JSON.parse(text.slice(stelle, schluss + 1)));
      stelle = schluss;
    } catch {
      continue;
    }
  }
  return teile;
}

const istSchluesselliste = (liste) =>
  liste.includes(KENNZEICHEN_DER_UEBERSETZUNG) && liste.every((eintrag) => typeof eintrag === "string");

function untergeordnete(wert) {
  if (typeof wert === "string") return wert.includes(KENNZEICHEN_DER_UEBERSETZUNG) ? jsonTeileIn(wert) : [];
  if (Array.isArray(wert)) return wert;
  return wert !== null && typeof wert === "object" ? Object.values(wert) : [];
}

function fundIn(wert) {
  if (Array.isArray(wert)) return istSchluesselliste(wert) ? wert : null;
  if (wert === null || typeof wert !== "object") return null;
  const namen = Object.keys(wert);
  return namen.includes(KENNZEICHEN_DER_UEBERSETZUNG) ? namen : null;
}

function sammleSchluessel(wert, funde) {
  const fund = fundIn(wert);
  if (fund) funde.push(fund);
  else for (const eintrag of untergeordnete(wert)) sammleSchluessel(eintrag, funde);
  return funde;
}

export function angefragteSchluessel(anfrage) {
  const funde = sammleSchluessel(anfrage, []);
  return funde.reduce((laengste, fund) => (fund.length > laengste.length ? fund : laengste), []);
}

function texteFuer(schluesselbestand, art, anfrageNummer) {
  const texte = Object.fromEntries(schluesselbestand.map((schluessel) => [schluessel, uebersetzt(schluessel, anfrageNummer)]));
  const [erster] = schluesselbestand;
  if (art === ANTWORT.SCHLUESSEL_FEHLT) delete texte[schluesselbestand.at(-1)];
  if (art === ANTWORT.KEIN_TEXT) texte[erster] = "";
  if (art === ANTWORT.PLATZHALTER_FEHLT) {
    for (const schluessel of schluesselbestand.filter((eintrag) => platzhalterIn(eintrag).length > 0)) {
      texte[schluessel] = uebersetzt(schluessel.replace(PLATZHALTER, "").trim(), anfrageNummer);
    }
  }
  return texte;
}

function antwortKoerper(anfrage, texte) {
  const werkzeuge = Array.isArray(anfrage.tools) ? anfrage.tools : [];
  const werkzeugName = anfrage.tool_choice?.name ?? werkzeuge[0]?.name;
  const inhalt = werkzeugName
    ? { type: "tool_use", id: "tu_texte", name: werkzeugName, input: { texte } }
    : { type: "text", text: JSON.stringify(texte) };
  return JSON.stringify({
    id: "msg_texte",
    type: "message",
    role: "assistant",
    model: "claude-haiku-4-5",
    content: [inhalt],
    stop_reason: werkzeugName ? "tool_use" : "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 400, output_tokens: 900 },
  });
}

function antworte(antwort, { status, koerper }) {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(koerper);
}

const ABGELEHNT = Object.freeze({
  status: HTTP_UNAUTHORIZED,
  koerper: JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }),
});

const FEHLER = Object.freeze({
  status: HTTP_ERROR,
  koerper: JSON.stringify({ type: "error", error: { type: "api_error", message: "kaputt" } }),
});

export async function starteUebersetzungsmodell() {
  const zustand = { art: ANTWORT.GUELTIG, anfragen: [], gehalten: null, offen: [] };
  const beantworte = (anfrage, antwort, anfrageNummer) => {
    if (zustand.art === ANTWORT.SCHWEIGT) return zustand.offen.push(antwort);
    if (zustand.art === ANTWORT.FEHLER) return antworte(antwort, FEHLER);
    const texte = texteFuer(angefragteSchluessel(anfrage), zustand.art, anfrageNummer);
    return antworte(antwort, { status: HTTP_OK, koerper: antwortKoerper(anfrage, texte) });
  };
  const server = http.createServer((anfrage, antwort) => {
    let roh = "";
    anfrage.on("data", (stueck) => (roh += stueck));
    anfrage.on("end", () => {
      if (!roh.includes(KENNZEICHEN_DER_UEBERSETZUNG)) return antworte(antwort, ABGELEHNT);
      const koerper = JSON.parse(roh);
      zustand.anfragen.push(koerper);
      const anfrageNummer = zustand.anfragen.length;
      if (zustand.gehalten) return zustand.gehalten.push(() => beantworte(koerper, antwort, anfrageNummer));
      return beantworte(koerper, antwort, anfrageNummer);
    });
  });
  await new Promise((bereit) => server.listen(0, "127.0.0.1", bereit));
  return {
    url: `http://127.0.0.1:${String(server.address().port)}`,
    anfragen: () => zustand.anfragen.length,
    schluessel: () => (zustand.anfragen.length === 0 ? [] : angefragteSchluessel(zustand.anfragen[0])),
    antworteMit: (art) => {
      zustand.art = art;
    },
    halten: () => {
      zustand.gehalten = [];
    },
    freigeben: () => {
      const wartend = zustand.gehalten ?? [];
      zustand.gehalten = null;
      for (const beantworten of wartend) beantworten();
    },
    close: () =>
      new Promise((fertig) => {
        for (const antwort of zustand.offen) antwort.destroy();
        server.closeAllConnections();
        server.close(fertig);
      }),
  };
}
