import { zeigeKarten } from "../gemeinsam/widget-schmal-messen.mjs";

const BILD_MS = 10;

function testuhrImBrowser(bildMs) {
  let [jetzt, nummer] = [1000, 0];
  const [bilder, wecker] = [new Map(), new Map()];
  const stelle = (wiederholt) => (rueckruf, ms = 0, ...werte) => {
    nummer += 1;
    wecker.set(nummer, { faellig: jetzt + ms, abstand: wiederholt ? ms : null, tu: () => rueckruf(...werte) });
    return nummer;
  };
  const loesche = (kennung) => { wecker.delete(kennung); };
  const naechsteNummer = (rueckruf) => {
    nummer += 1;
    bilder.set(nummer, rueckruf);
    return nummer;
  };
  Object.assign(performance, { now: () => jetzt });
  Object.assign(globalThis, {
    setTimeout: stelle(false), clearTimeout: loesche, setInterval: stelle(true), clearInterval: loesche,
    requestAnimationFrame: naechsteNummer, cancelAnimationFrame: (kennung) => { bilder.delete(kennung); },
    requestIdleCallback: stelle(false), cancelIdleCallback: loesche,
  });
  globalThis.testuhr = {
    offeneBilder: () => bilder.size,
    naechstesBild() {
      jetzt += bildMs;
      for (const [kennung, { faellig, abstand, tu }] of [...wecker]) {
        if (faellig > jetzt || !wecker.has(kennung)) continue;
        if (abstand === null) wecker.delete(kennung);
        else wecker.get(kennung).faellig += abstand;
        tu();
      }
      if (globalThis.document.visibilityState === "hidden") return;
      const dran = [...bilder];
      bilder.clear();
      for (const [, rueckruf] of dran) rueckruf(jetzt);
    },
  };
}

function messgeraet(doc) {
  const [FLUEGELMITTE_LINKS_PX, FLUEGEL_NAHE_PX, LINIE_NAHE_PX] = [28, 10, 1];
  const reihe = doc.querySelector(".verbindung");
  const zuSehen = (element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const canvas = () => reihe.querySelector("canvas");
  const fluegel = () => (canvas() && zuSehen(canvas()) ? canvas() : doc.querySelector("[data-wing] img"));
  const mitte = ({ left, right, top, bottom }) => ({ x: (left + right) / 2, y: (top + bottom) / 2 });
  const FLUEGEL_PX = 72;
  const WURZEL_AB_MITTE_PX = { x: (0.26 - 0.5) * FLUEGEL_PX, y: (0.86 - 0.5) * FLUEGEL_PX };
  const drehung = (element) => {
    const { a, b } = new doc.defaultView.DOMMatrix(doc.defaultView.getComputedStyle(element).transform);
    return Math.atan2(b, a);
  };
  const inGrad = (bogenmass) => Math.round((bogenmass * 180) / Math.PI);
  const fluegelMitte = () => mitte(fluegel().getBoundingClientRect());
  const fluegelPx = () => fluegelMitte().x - reihe.getBoundingClientRect().left - FLUEGELMITTE_LINKS_PX;
  const liniePx = () => doc.querySelector(".track").getBoundingClientRect().width;
  const nahe = (px, soll, toleranz) => Math.abs(px - soll) <= toleranz;
  const gemalt = () => {
    const { width, height } = canvas();
    const { data } = canvas().getContext("2d").getImageData(0, 0, width, height);
    return data.some((wert) => wert > 0);
  };
  return {
    fluegelPx,
    hoehePx: () => fluegelMitte().y,
    linieDa: () => liniePx() > LINIE_NAHE_PX,
    ort() {
      if (nahe(fluegelPx(), 0, FLUEGEL_NAHE_PX)) return "links";
      return nahe(fluegelPx(), reihe.clientWidth - 132, FLUEGEL_NAHE_PX) ? "bei der Büste" : "unterwegs";
    },
    linie() {
      const laengen = { "keine": 0, "voll": reihe.clientWidth - 183, "eingezogen": 0.38 * (reihe.clientWidth - 116) };
      return Object.keys(laengen).find((name) => nahe(liniePx(), laengen[name], LINIE_NAHE_PX)) ?? `${Math.round(liniePx())} px`;
    },
    bueste() {
      const bild = doc.querySelector("[data-bueste]");
      if (!zuSehen(bild)) return "nicht zu sehen";
      const { opacity } = doc.defaultView.getComputedStyle(bild);
      return `${inGrad(drehung(bild))}°, Deckkraft ${Number(Number(opacity).toFixed(1))}`;
    },
    sichtbareFluegel: () => [canvas(), doc.querySelector("[data-wing] img")].filter((bild) => bild && zuSehen(bild)).length,
    fluegelNeigungGrad: () => inGrad(drehung(fluegel())),
    wurzelPx() {
      const [{ x, y }, winkel] = [fluegelMitte(), drehung(fluegel())];
      const { x: nebenPx, y: unterPx } = WURZEL_AB_MITTE_PX;
      return { x: x + nebenPx * Math.cos(winkel) - unterPx * Math.sin(winkel), y: y + nebenPx * Math.sin(winkel) + unterPx * Math.cos(winkel) };
    },
    fluegelZuSehen: () => (fluegel() === canvas() ? gemalt() : zuSehen(fluegel())),
  };
}

function wegschreiber(messe) {
  const merke = (liste, wert) => { if (liste.at(-1) !== wert) liste.push(wert); };
  let spur = null;
  const beginne = () => { spur = { weg: [], linienweg: [], groessterSprungPx: 0, hoehen: [], letztePx: messe.fluegelPx() }; };
  beginne();
  return {
    beginne,
    schreibe() {
      const px = messe.fluegelPx();
      merke(spur.weg, messe.ort());
      merke(spur.linienweg, messe.linieDa() ? "da" : "keine");
      spur.groessterSprungPx = Math.max(spur.groessterSprungPx, Math.abs(px - spur.letztePx));
      spur.letztePx = px;
      spur.hoehen.push(messe.hoehePx());
    },
    bisher: () => ({
      weg: [...spur.weg],
      linienweg: [...spur.linienweg],
      groessterSprungPx: Math.round(spur.groessterSprungPx),
      abweichungVonDerGeradenPx: Math.round(Math.max(...spur.hoehen) - Math.min(...spur.hoehen)),
    }),
  };
}

function nachrichtenweg(karte, host) {
  const offeneAbfragen = [];
  host.addEventListener("message", ({ data }) => {
    if (data?.method === "tools/call" && data.params.name === "get_call_status") offeneAbfragen.push(data.id);
  });
  const kommtAn = (ziel, sende) => new Promise((fertig) => {
    ziel.addEventListener("message", function hoere({ data }) {
      if (data?.probe !== true) return;
      ziel.removeEventListener("message", hoere);
      fertig();
    });
    sende();
  });
  const abfragenAngekommen = () => kommtAn(host, () => host.postMessage({ probe: true }, "*"));
  const sende = async (nachricht) => {
    await kommtAn(karte, () => {
      host.senden(nachricht);
      host.senden({ probe: true });
    });
    await abfragenAngekommen();
  };
  const alsErgebnis = (inhalt) => ({ structuredContent: { call_id: "c1", ...inhalt } });
  return {
    abfragenAngekommen,
    placeCall: (inhalt) => sende({ method: "ui/notifications/tool-result", params: alsErgebnis(inhalt) }),
    async antwort(inhalt) {
      const id = offeneAbfragen.shift();
      if (id === undefined) throw new Error(`Testaufbau: Keine Abfrage offen, auf die ${JSON.stringify(inhalt)} antworten könnte`);
      await sende(inhalt === "fehler" ? { id, error: { code: -32000, message: "denied" } } : { id, result: alsErgebnis(inhalt) });
    },
  };
}

function sichtbarkeit(doc, host) {
  const HOECHSTENS_BILDER = 300;
  const karte = doc.defaultView;
  const rahmen = karte.frameElement;
  const echtesBild = () => new Promise((fertig) => host.requestAnimationFrame(fertig));
  const FLUEGELREIHE = ".verbindung";
  const imBild = async (soll, teil = FLUEGELREIHE) => {
    let gesehen = null;
    const waechter = new karte.IntersectionObserver((eintraege) => { gesehen = eintraege.at(-1).isIntersecting; });
    waechter.observe(doc.querySelector(teil));
    for (let i = 0; i < HOECHSTENS_BILDER && gesehen !== soll; i += 1) await echtesBild();
    waechter.disconnect();
    if (gesehen !== soll) throw new Error(`Testaufbau: ${teil} ist nicht ${soll ? "im" : "aus dem"} Bild`);
  };
  return {
    async ausDemBild() {
      rahmen.style.marginTop = "5000px";
      await imBild(false);
    },
    async nurUntererTeilImBild() {
      rahmen.style.marginTop = `${-doc.querySelector(FLUEGELREIHE).getBoundingClientRect().bottom - 20}px`;
      await imBild(false);
      await imBild(true, "[data-duration-display]");
    },
    async insBild() {
      rahmen.style.marginTop = "0";
      await imBild(true);
    },
    reiter(stand) {
      Object.defineProperty(doc, "visibilityState", { configurable: true, value: stand });
      doc.dispatchEvent(new karte.Event("visibilitychange"));
    },
    async breite(px) {
      rahmen.style.width = `${px}px`;
      await echtesBild();
      await echtesBild();
    },
  };
}

async function spieleAb(doc, bildMs) {
  const karte = doc.defaultView;
  const { testuhr: uhr, ablauf, parent: host } = karte;
  const messe = messgeraet(doc);
  const spur = wegschreiber(messe);
  const { abfragenAngekommen, placeCall, antwort } = nachrichtenweg(karte, host);
  const text = (auswahl) => {
    const { textContent } = doc.querySelector(auswahl);
    return textContent.replace(/\s+/g, " ").trim();
  };
  const gesehen = {};
  const tu = {
    placeCall,
    antwort,
    ...sichtbarkeit(doc, host),
    abHier: spur.beginne,
    async warte(ms) {
      for (let vergangen = 0; vergangen < ms; vergangen += bildMs) {
        uhr.naechstesBild();
        spur.schreibe();
      }
      await abfragenAngekommen();
    },
    schau(name) {
      gesehen[name] = {
        ...spur.bisher(),
        fluegel: messe.ort(),
        linie: messe.linie(),
        bueste: messe.bueste(),
        fluegelZuSehen: messe.fluegelZuSehen(),
        sichtbareFluegel: messe.sichtbareFluegel(),
        fluegelNeigungGrad: messe.fluegelNeigungGrad(),
        wurzelPx: messe.wurzelPx(),
        ueberschrift: text("h1"),
        dauer: text("[data-duration-display]"),
        angeforderteBilder: uhr.offeneBilder(),
      };
    },
  };
  await tu.warte(100);
  for (const [was, wert] of ablauf) await tu[was](wert);
  return gesehen;
}

const IM_BROWSER = [messgeraet, wegschreiber, nachrichtenweg, sichtbarkeit, spieleAb].join("\n");
const REITER = (stand) => `Object.defineProperty(document, "visibilityState", { configurable: true, value: ${JSON.stringify(stand)} });`;
const OHNE_ZEICHENFLAECHE = "HTMLCanvasElement.prototype.getContext = () => null;";

export async function spieleAnrufeAb(chrome, html, anrufe) {
  const faelle = anrufe.map(({ ablauf, breite = 440, bewegung, reiter = "visible", zeichenflaeche = true }) => {
    const vorab = `<script>(${testuhrImBrowser})(${BILD_MS});globalThis.ablauf=${JSON.stringify(ablauf)};${REITER(reiter)}${zeichenflaeche ? "" : OHNE_ZEICHENFLAECHE}</script>`;
    return { html: html.replace("<head>", () => `<head>${vorab}`), breite, bewegung };
  });
  return zeigeKarten(chrome, faelle, `(doc) => {
${IM_BROWSER}
return spieleAb(doc, ${BILD_MS});
}`);
}
