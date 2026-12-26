const HTTP_OK = 200;
const HTTP_UNGUELTIG = 400;
const SENDETAKT_S = 60;
const JUENGSTER_PUNKT_S = 5;
const GEDAECHTNIS_S = 14_400;
const RUECKSCHAU_S = 300;
const SCHRITT_S = 60;
const SEKUNDEN_JE = Object.freeze({ s: 1, m: 60, h: 3600, d: 86_400 });
const TEIL = /\s*(?:(?<dauer>\d+[smhd])|(?<zahl>\d+(?:\.\d+)?)|(?<wort>[a-zA-Z_]\w*)|(?<text>"(?:[^"\\]|\\.)*")|(?<zeichen>=~|!~|!=|[-+*/(){}[\],=:]))\s*/y;
const PRUEFE = {
  "=": (wert, soll) => wert === soll,
  "!=": (wert, soll) => wert !== soll,
  "=~": (wert, soll) => new RegExp(`^(?:${soll})$`).test(wert),
  "!~": (wert, soll) => !new RegExp(`^(?:${soll})$`).test(wert),
};
const RECHNE = { "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => a / b };
const FASSE_ZUSAMMEN = {
  sum: (werte) => werte.reduce((summe, wert) => summe + wert, 0),
  max: (werte) => Math.max(...werte),
  min: (werte) => Math.min(...werte),
};
const zunahme = (werte) => werte.slice(1).reduce((summe, wert, stelle) => summe + (wert < werte[stelle] ? wert : wert - werte[stelle]), 0);
const UEBER_ZEIT = {
  max_over_time: (werte) => Math.max(...werte),
  min_over_time: (werte) => Math.min(...werte),
  last_over_time: (werte) => werte.at(-1),
  increase: (werte) => (werte.length < 2 ? undefined : zunahme(werte)),
};

function zerlege(frage) {
  const teile = [];
  TEIL.lastIndex = 0;
  while (TEIL.lastIndex < frage.length) {
    const ab = TEIL.lastIndex;
    const treffer = TEIL.exec(frage);
    if (treffer === null) throw new Error(`unlesbar ab: ${frage.slice(ab)}`);
    const [art, wert] = Object.entries(treffer.groups).find(([, inhalt]) => inhalt !== undefined);
    teile.push({ art, wert });
  }
  return teile;
}

const schluessel = (labels) => JSON.stringify(Object.entries(labels).toSorted(([a], [b]) => a.localeCompare(b)));
const istZahl = (wert) => typeof wert === "number";
const sekunden = (dauer) => Number(dauer.slice(0, -1)) * SEKUNDEN_JE[dauer.at(-1)];

function verrechne(zeichen, links, rechts) {
  const rechne = RECHNE[zeichen];
  if (istZahl(links) && istZahl(rechts)) return rechne(links, rechts);
  if (istZahl(rechts)) return links.map(({ labels, wert }) => ({ labels, wert: rechne(wert, rechts) }));
  if (istZahl(links)) return rechts.map(({ labels, wert }) => ({ labels, wert: rechne(links, wert) }));
  const partner = new Map(rechts.map(({ labels, wert }) => [schluessel(labels), wert]));
  return links.filter(({ labels }) => partner.has(schluessel(labels))).map(({ labels, wert }) => ({ labels, wert: rechne(wert, partner.get(schluessel(labels))) }));
}

function oder(links, rechts) {
  const vorhanden = new Set(links.map(({ labels }) => schluessel(labels)));
  return [...links, ...rechts.filter(({ labels }) => !vorhanden.has(schluessel(labels)))];
}

function gruppiere(art, reihen, nach) {
  const gruppen = new Map();
  for (const { labels, wert } of reihen) {
    const behalten = Object.fromEntries(nach.filter((name) => labels[name] !== undefined).map((name) => [name, labels[name]]));
    const gruppe = gruppen.get(schluessel(behalten)) ?? { labels: behalten, werte: [] };
    gruppe.werte.push(wert);
    gruppen.set(schluessel(behalten), gruppe);
  }
  return [...gruppen.values()].map(({ labels, werte }) => ({ labels, wert: FASSE_ZUSAMMEN[art](werte) }));
}

function auswahl(alleReihen, name, matcher) {
  const passend = alleReihen.filter((reihe) => reihe.name === name && matcher.every(([label, art, soll]) => PRUEFE[art](reihe.labels[label] ?? "", soll)));
  const punkte = (reihe, vonS, dauerS) => reihe.punkte.filter(({ vorS }) => vorS >= vonS && vorS < vonS + dauerS).map(({ wert }) => wert);
  return {
    um: (vorS) => passend.map((reihe) => ({ labels: reihe.labels, wert: punkte(reihe, vorS, RUECKSCHAU_S).at(-1) })).filter(({ wert }) => wert !== undefined),
    bereich: (vorS, dauerS) => passend.map((reihe) => ({ labels: reihe.labels, werte: punkte(reihe, vorS, dauerS) })).filter(({ werte }) => werte.length > 0),
  };
}

function unterabfrage(ausdruck, dauerS, schrittS) {
  return (vorS) => {
    const reihen = new Map();
    for (let alter = Math.ceil(dauerS / schrittS) * schrittS - schrittS; alter >= 0; alter -= schrittS) {
      for (const { labels, wert } of ausdruck.um(vorS + alter)) {
        const reihe = reihen.get(schluessel(labels)) ?? { labels, werte: [] };
        reihe.werte.push(wert);
        reihen.set(schluessel(labels), reihe);
      }
    }
    return [...reihen.values()];
  };
}

function lese(frage, alleReihen) {
  const teile = zerlege(frage);
  let stelle = 0;
  const kommt = (wert) => teile[stelle]?.wert === wert;
  const nimm = (erwartet) => {
    const teil = teile[stelle];
    if (teil === undefined || (erwartet !== undefined && teil.wert !== erwartet)) throw new Error(`erwartet ${erwartet ?? "mehr"}, war ${teil?.wert ?? "das Ende"}: ${frage}`);
    stelle += 1;
    return teil.wert;
  };
  const liste = (ende, lies) => {
    const eintraege = [];
    while (!kommt(ende)) {
      eintraege.push(lies());
      if (!kommt(ende)) nimm(",");
    }
    nimm(ende);
    return eintraege;
  };
  const labelNamen = () => {
    if (!kommt("by")) return undefined;
    nimm("by");
    nimm("(");
    return liste(")", nimm);
  };

  function versetzt(innen) {
    const versatzS = sekunden(nimm());
    return Object.fromEntries(Object.entries(innen).map(([art, lies]) => [art, (vorS, dauerS) => lies(vorS + versatzS, dauerS)]));
  }

  function bereichVon(innen) {
    const dauerS = sekunden(nimm());
    if (nimm() === "]") {
      if (innen.bereich === undefined) throw new Error(`ein Bereich ohne Doppelpunkt braucht eine Reihe: ${frage}`);
      return { fenster: (vorS) => innen.bereich(vorS, dauerS) };
    }
    const schrittS = kommt("]") ? SCHRITT_S : sekunden(nimm());
    nimm("]");
    return { fenster: unterabfrage(innen, dauerS, schrittS) };
  }

  function mitZusatz(grund) {
    let ausdruck = grund;
    while (kommt("[") || kommt("offset")) ausdruck = nimm() === "offset" ? versetzt(ausdruck) : bereichVon(ausdruck);
    return ausdruck;
  }

  function funktion(name) {
    nimm("(");
    const [ausdruck, ...weitere] = liste(")", veroderung);
    if (name === "vector") return { um: (vorS) => [{ labels: {}, wert: ausdruck.um(vorS) }] };
    if (name === "clamp_min") return { um: (vorS) => ausdruck.um(vorS).map(({ labels, wert }) => ({ labels, wert: Math.max(wert, weitere[0].um(vorS)) })) };
    if (UEBER_ZEIT[name] === undefined || ausdruck.fenster === undefined) throw new Error(`${name} fehlt im Nachbau oder braucht einen Bereich: ${frage}`);
    return { um: (vorS) => ausdruck.fenster(vorS).map(({ labels, werte }) => ({ labels, wert: UEBER_ZEIT[name](werte) })).filter(({ wert }) => wert !== undefined) };
  }

  function zusammenfassung(name) {
    const davor = labelNamen();
    nimm("(");
    const ausdruck = veroderung();
    nimm(")");
    const nach = davor ?? labelNamen() ?? [];
    return { um: (vorS) => gruppiere(name, ausdruck.um(vorS), nach) };
  }

  function benannt(name) {
    if (FASSE_ZUSAMMEN[name] !== undefined) return zusammenfassung(name);
    if (kommt("(")) return funktion(name);
    if (!kommt("{")) return auswahl(alleReihen, name, []);
    nimm("{");
    return auswahl(alleReihen, name, liste("}", () => [nimm(), nimm(), JSON.parse(nimm())]));
  }

  function einzeln() {
    const { art } = teile[stelle] ?? {};
    const wert = nimm();
    if (art === "zahl") return { um: () => Number(wert) };
    if (art === "wort") return mitZusatz(benannt(wert));
    if (wert !== "(") throw new Error(`unerwartet ${wert}: ${frage}`);
    const innen = veroderung();
    nimm(")");
    return mitZusatz(innen);
  }

  function kette(zeichen, naechste, verbinde) {
    let links = naechste();
    while (zeichen.some(kommt)) {
      const [davor, art, rechts] = [links, nimm(), naechste()];
      links = { um: (vorS) => verbinde(art, davor.um(vorS), rechts.um(vorS)) };
    }
    return links;
  }

  const punktrechnung = () => kette(["*", "/"], einzeln, verrechne);
  const strichrechnung = () => kette(["+", "-"], punktrechnung, verrechne);
  function veroderung() {
    return kette(["or"], strichrechnung, (_art, links, rechts) => oder(links, rechts));
  }

  const ausdruck = veroderung();
  if (stelle < teile.length || ausdruck.um === undefined) throw new Error(`keine ganze Abfrage: ${frage}`);
  return ausdruck;
}

export function reihe(name, labels, wertVor) {
  const punkte = [];
  for (let vorS = GEDAECHTNIS_S + JUENGSTER_PUNKT_S; vorS >= 0; vorS -= SENDETAKT_S) {
    const wert = wertVor(vorS);
    if (wert !== undefined) punkte.push({ vorS, wert });
  }
  return { name, labels, punkte };
}

export function prometheus(alleReihen) {
  return (frage) => {
    try {
      const ergebnis = lese(frage, alleReihen).um(0);
      const result = ergebnis.map(({ labels, wert }) => ({ metric: labels, value: [0, String(wert)] }));
      return Response.json({ status: "success", data: { resultType: "vector", result } }, { status: HTTP_OK });
    } catch (fehler) {
      return Response.json({ status: "error", errorType: "bad_data", error: fehler.message }, { status: HTTP_UNGUELTIG });
    }
  };
}
