const HTTP_OK = 200;
const HTTP_UNGUELTIG = 400;
export const SENDETAKT_S = 60;
const JUENGSTER_PUNKT_S = 5;
const GEDAECHTNIS_S = 14_400;
const RUECKSCHAU_S = 300;
const SCHRITT_S = 60;
const JETZT_S = 1_800_000_000;
const RANDLUFT = 1.1;
const SEKUNDEN_JE = Object.freeze({ s: 1, m: 60, h: 3600, d: 86_400 });
const TEIL = /\s*(?:(?<dauer>\d+[smhd])|(?<zahl>\d+(?:\.\d+)?)|(?<wort>[a-zA-Z_]\w*)|(?<text>"(?:[^"\\]|\\.)*")|(?<zeichen>=~|!~|!=|==|<=|>=|[-+*/(){}[\],=:<>]))\s*/y;
const PRUEFE = {
  "=": (wert, soll) => wert === soll,
  "!=": (wert, soll) => wert !== soll,
  "=~": (wert, soll) => new RegExp(`^(?:${soll})$`).test(wert),
  "!~": (wert, soll) => !new RegExp(`^(?:${soll})$`).test(wert),
};
const RECHNE = { "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => a / b };
const VERGLEICHE = { "==": (a, b) => a === b, "!=": (a, b) => a !== b, "<=": (a, b) => a <= b, ">=": (a, b) => a >= b, "<": (a, b) => a < b, ">": (a, b) => a > b };
const FASSE_ZUSAMMEN = {
  sum: (werte) => werte.reduce((summe, wert) => summe + wert, 0),
  max: (werte) => Math.max(...werte),
  min: (werte) => Math.min(...werte),
  count: (werte) => werte.length,
};
const zunahme = (werte) => werte.slice(1).reduce((summe, wert, stelle) => summe + (wert < werte[stelle] ? wert : wert - werte[stelle]), 0);

function hochgerechneteZunahme(punkte, { vorS, dauerS }) {
  if (punkte.length < 2) return undefined;
  const [erster, letzter] = [punkte[0], punkte.at(-1)];
  const gemessen = zunahme(punkte.map(({ wert }) => wert));
  const spanneS = erster.vorS - letzter.vorS;
  const abstandS = spanneS / (punkte.length - 1);
  const bisZumRand = (luftS) => (luftS >= abstandS * RANDLUFT ? abstandS / 2 : luftS);
  const bisNullS = gemessen > 0 ? spanneS * (erster.wert / gemessen) : Infinity;
  const davorS = Math.min(bisZumRand(vorS + dauerS - erster.vorS), bisNullS);
  return (gemessen * (spanneS + davorS + bisZumRand(letzter.vorS - vorS))) / spanneS;
}

const ausWerten = (fasse) => (punkte) => fasse(punkte.map(({ wert }) => wert));
const UEBER_ZEIT = {
  max_over_time: ausWerten((werte) => Math.max(...werte)),
  min_over_time: ausWerten((werte) => Math.min(...werte)),
  last_over_time: ausWerten((werte) => werte.at(-1)),
  count_over_time: ausWerten((werte) => werte.length),
  sum_over_time: ausWerten(FASSE_ZUSAMMEN.sum),
  resets: ausWerten((werte) => werte.filter((wert, stelle) => wert < werte[stelle - 1]).length),
  increase: hochgerechneteZunahme,
  rate: (punkte, fenster) => {
    const gewachsen = hochgerechneteZunahme(punkte, fenster);
    return gewachsen === undefined ? undefined : gewachsen / fenster.dauerS;
  },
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

const bekannteSchluessel = new WeakMap();
function schluessel(labels) {
  const bekannt = bekannteSchluessel.get(labels) ?? JSON.stringify(Object.entries(labels).toSorted(([a], [b]) => a.localeCompare(b)));
  bekannteSchluessel.set(labels, bekannt);
  return bekannt;
}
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

function filtere(zeichen, links, rechts) {
  const gilt = VERGLEICHE[zeichen];
  if (istZahl(links)) throw new Error(`links von ${zeichen} braucht der Nachbau eine Reihe`);
  if (istZahl(rechts)) return links.filter(({ wert }) => gilt(wert, rechts));
  const partner = new Map(rechts.map(({ labels, wert }) => [schluessel(labels), wert]));
  return links.filter(({ labels, wert }) => partner.has(schluessel(labels)) && gilt(wert, partner.get(schluessel(labels))));
}

function verknuepfe(art, links, rechts) {
  const [kennungenLinks, kennungenRechts] = [links, rechts].map((reihen) => new Set(reihen.map(({ labels }) => schluessel(labels))));
  if (art === "and") return links.filter(({ labels }) => kennungenRechts.has(schluessel(labels)));
  return [...links, ...rechts.filter(({ labels }) => !kennungenLinks.has(schluessel(labels)))];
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

const nachGroesse = (eins, zwei) => Number.isNaN(eins.wert) - Number.isNaN(zwei.wert) || zwei.wert - eins.wert;

function quantilAusStufen(anteil, stufen) {
  const [letzte, vorletzte] = [stufen.at(-1), stufen.at(-2)];
  if (letzte.grenze !== Infinity || vorletzte === undefined || letzte.bisher === 0) return NaN;
  const rang = anteil * letzte.bisher;
  const stelle = stufen.findIndex(({ bisher }) => bisher >= rang);
  const { grenze, bisher } = stufen[stelle];
  if (grenze === Infinity) return vorletzte.grenze;
  const davor = stufen[stelle - 1] ?? { grenze: Math.min(0, grenze), bisher: 0 };
  return davor.grenze + ((grenze - davor.grenze) * (rang - davor.bisher)) / (bisher - davor.bisher);
}

function quantile(anteil, reihen) {
  const verteilungen = new Map();
  for (const { labels: { le, ...labels }, wert } of reihen.filter((reihe) => reihe.labels.le !== undefined)) {
    const verteilung = verteilungen.get(schluessel(labels)) ?? { labels, stufen: [] };
    verteilung.stufen.push({ grenze: le === "+Inf" ? Infinity : Number(le), bisher: wert });
    verteilungen.set(schluessel(labels), verteilung);
  }
  return [...verteilungen.values()].map(({ labels, stufen }) => ({ labels, wert: quantilAusStufen(anteil, stufen.toSorted((eins, zwei) => eins.grenze - zwei.grenze)) }));
}

function ersetzeLabel(reihen, [ziel, ersatz, quelle, muster]) {
  const ganz = new RegExp(`^(?:${muster})$`);
  return reihen.map(({ labels, wert }) => {
    const gelesen = labels[quelle] ?? "";
    if (!ganz.test(gelesen)) return { labels, wert };
    const alle = { ...labels, [ziel]: gelesen.replace(ganz, ersatz) };
    return { labels: Object.fromEntries(Object.entries(alle).filter(([, inhalt]) => inhalt !== "")), wert };
  });
}

const MIT_ZAHL_DAVOR = {
  topk: (anzahl, reihen) => reihen.toSorted(nachGroesse).slice(0, anzahl),
  histogram_quantile: quantile,
};

function ersteStelleNach(punkte, vorS) {
  let [von, bis] = [0, punkte.length];
  while (von < bis) {
    const mitte = Math.floor((von + bis) / 2);
    if (punkte[mitte].vorS >= vorS) von = mitte + 1;
    else bis = mitte;
  }
  return von;
}

function jeZeitpunktEinmal(lies) {
  const bekannt = new Map();
  return (vorS) => {
    if (!bekannt.has(vorS)) bekannt.set(vorS, lies(vorS));
    return bekannt.get(vorS);
  };
}

function auswahl(alleReihen, name, matcher) {
  const passend = alleReihen.filter((reihe) => reihe.name === name && matcher.every(([label, art, soll]) => PRUEFE[art](reihe.labels[label] ?? "", soll)));
  const spannen = passend.filter(({ punkte: eigene }) => eigene.length > 0).map(({ labels, punkte: eigene }) => ({ labels, eigene, aeltesterS: eigene[0].vorS, juengsterS: eigene.at(-1).vorS }));
  const punkte = (reihe, vonS, dauerS) => reihe.punkte.slice(ersteStelleNach(reihe.punkte, vonS + dauerS), ersteStelleNach(reihe.punkte, vonS));
  return {
    um: jeZeitpunktEinmal((vorS) => {
      const lebend = spannen.filter(({ aeltesterS, juengsterS }) => aeltesterS >= vorS && juengsterS < vorS + RUECKSCHAU_S);
      const juengste = lebend.map(({ labels, eigene }) => ({ labels, punkt: eigene[ersteStelleNach(eigene, vorS) - 1] }));
      return juengste.filter(({ punkt }) => punkt.vorS < vorS + RUECKSCHAU_S).map(({ labels, punkt }) => ({ labels, wert: punkt.wert }));
    }),
    bereich: (vorS, dauerS) => passend.map((reihe) => ({ labels: reihe.labels, punkte: punkte(reihe, vorS, dauerS) })).filter((reihe) => reihe.punkte.length > 0),
  };
}

function jeAuswahlEinmal(alleReihen) {
  const bekannt = new Map();
  return (name, matcher) => {
    const kennung = JSON.stringify([name, matcher]);
    if (!bekannt.has(kennung)) bekannt.set(kennung, auswahl(alleReihen, name, matcher));
    return bekannt.get(kennung);
  };
}

function unterabfrage(ausdruck, dauerS, schrittS) {
  return (vorS) => {
    const reihen = new Map();
    for (let alter = Math.ceil(dauerS / schrittS) * schrittS - schrittS; alter >= 0; alter -= schrittS) {
      for (const { labels, wert } of ausdruck.um(vorS + alter)) {
        const reihe = reihen.get(schluessel(labels)) ?? { labels, punkte: [] };
        reihe.punkte.push({ vorS: vorS + alter, wert });
        reihen.set(schluessel(labels), reihe);
      }
    }
    return [...reihen.values()];
  };
}

function lese(frage, alleReihen) {
  const teile = zerlege(frage);
  const waehle = jeAuswahlEinmal(alleReihen);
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
    const verschoben = Object.entries(innen).map(([art, lies]) => [art, typeof lies === "function" ? (vorS, dauerS) => lies(vorS + versatzS, dauerS) : lies]);
    return Object.fromEntries(verschoben);
  }

  function bereichVon(innen) {
    const dauerS = sekunden(nimm());
    if (nimm() === "]") {
      if (innen.bereich === undefined) throw new Error(`ein Bereich ohne Doppelpunkt braucht eine Reihe: ${frage}`);
      return { dauerS, fenster: (vorS) => innen.bereich(vorS, dauerS) };
    }
    const schrittS = kommt("]") ? SCHRITT_S : sekunden(nimm());
    nimm("]");
    return { dauerS, fenster: unterabfrage(innen, dauerS, schrittS) };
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
    if (name === "label_replace") return { um: (vorS) => ersetzeLabel(ausdruck.um(vorS), weitere.map((text) => text.um(vorS))) };
    if (MIT_ZAHL_DAVOR[name] !== undefined) return { um: (vorS) => MIT_ZAHL_DAVOR[name](ausdruck.um(vorS), weitere[0].um(vorS)) };
    if (UEBER_ZEIT[name] === undefined || ausdruck.fenster === undefined) throw new Error(`${name} fehlt im Nachbau oder braucht einen Bereich: ${frage}`);
    return { um: (vorS) => ausdruck.fenster(vorS).map(({ labels, punkte }) => ({ labels, wert: UEBER_ZEIT[name](punkte, { vorS, dauerS: ausdruck.dauerS }) })).filter(({ wert }) => wert !== undefined) };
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
    if (!kommt("{")) return waehle(name, []);
    nimm("{");
    return waehle(name, liste("}", () => [nimm(), nimm(), JSON.parse(nimm())]));
  }

  function einzeln() {
    const { art } = teile[stelle] ?? {};
    const wert = nimm();
    if (art === "zahl") return { um: () => Number(wert) };
    if (art === "text") return { um: () => JSON.parse(wert) };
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
  const verundung = () => kette(["and"], () => kette(Object.keys(VERGLEICHE), strichrechnung, filtere), verknuepfe);
  function veroderung() {
    return kette(["or"], verundung, verknuepfe);
  }

  const ausdruck = veroderung();
  if (stelle < teile.length || (ausdruck.um ?? ausdruck.fenster) === undefined) throw new Error(`keine ganze Abfrage: ${frage}`);
  return ausdruck;
}

export function reiheSeit(seitS, { name, labels, wertVor }) {
  const punkte = [];
  for (let vorS = Math.floor(seitS / SENDETAKT_S) * SENDETAKT_S + JUENGSTER_PUNKT_S; vorS >= 0; vorS -= SENDETAKT_S) {
    const wert = wertVor(vorS);
    if (wert !== undefined) punkte.push({ vorS, wert });
  }
  return { name, labels, punkte };
}

export const reihe = (name, labels, wertVor) => reiheSeit(GEDAECHTNIS_S, { name, labels, wertVor });

function werteAus({ um, fenster }, { jetztS, zeitpunktS }) {
  const vorher = jetztS - zeitpunktS;
  if (um === undefined) {
    const result = fenster(vorher).map(({ labels, punkte }) => ({ metric: labels, values: punkte.map(({ vorS, wert }) => [jetztS - vorS, String(wert)]) }));
    return { resultType: "matrix", result };
  }
  return { resultType: "vector", result: um(vorher).map(({ labels, wert }) => ({ metric: labels, value: [zeitpunktS, String(wert)] })) };
}

export function prometheus(alleReihen) {
  return (frage, { jetztS = JETZT_S, zeitpunktS = jetztS } = {}) => {
    try {
      return Response.json({ status: "success", data: werteAus(lese(frage, alleReihen), { jetztS, zeitpunktS }) }, { status: HTTP_OK });
    } catch (fehler) {
      return Response.json({ status: "error", errorType: "bad_data", error: fehler.message }, { status: HTTP_UNGUELTIG });
    }
  };
}
