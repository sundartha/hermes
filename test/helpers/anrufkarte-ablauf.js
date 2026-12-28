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

function meldetSichtbarkeitGesammelt() {
  const waechter = new Set();
  const Echt = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class extends Echt {
    constructor(rueckruf, optionen) {
      super(rueckruf, optionen);
      this.melde = (eintraege) => rueckruf(eintraege, this);
      this.ziele = [];
    }
    observe(ziel) {
      this.ziele.push(ziel);
      waechter.add(this);
      super.observe(ziel);
    }
    disconnect() {
      waechter.delete(this);
      super.disconnect();
    }
  };
  globalThis.meldeWegUndZurueck = () => {
    if (waechter.size === 0) throw new Error("Testaufbau: Die Karte beobachtet nicht, ob sie im Bild ist");
    for (const { ziele, melde } of waechter) {
      for (const target of ziele) melde([{ target, isIntersecting: false }, { target, isIntersecting: true }]);
    }
  };
}

function lesegeraet(doc) {
  const KEIN_FACH = "Die Karte hat kein Element [data-fach]";
  const GERUNDET_PX = 1;
  const einzeilig = (text) => text.replace(/\s+/g, " ").trim();
  const blaetter = (wurzel) => [...wurzel.querySelectorAll("*")].filter((el) => el.childElementCount === 0 && el.checkVisibility() && einzeilig(el.textContent));
  const letztesZeichen = (el) => {
    const texte = doc.createTreeWalker(el, 4);
    let [knoten, stelle] = [null, -1];
    while (texte.nextNode()) {
      const { currentNode } = texte;
      const { length } = currentNode.data.trimEnd();
      if (length > 0) [knoten, stelle] = [currentNode, length];
    }
    const bereich = doc.createRange();
    bereich.setStart(knoten, stelle - 1);
    bereich.setEnd(knoten, stelle);
    return bereich.getBoundingClientRect();
  };
  const innerhalb = (zeichen, el) => {
    const rand = el.getBoundingClientRect();
    return zeichen.bottom <= rand.bottom + GERUNDET_PX && zeichen.right <= rand.right + GERUNDET_PX;
  };
  const gesprocheneTexte = (zeile) => {
    for (const bewegung of zeile.getAnimations({ subtree: true })) bewegung.finish();
    const zuSehen = (el) => {
      const { opacity, visibility, display } = doc.defaultView.getComputedStyle(el);
      return opacity !== "0" && visibility === "visible" && display !== "none" && (el === zeile || zuSehen(el.parentElement));
    };
    const texte = doc.createTreeWalker(zeile, 4);
    const gefunden = [];
    while (texte.nextNode()) if (zuSehen(texte.currentNode.parentElement)) gefunden.push(texte.currentNode);
    return gefunden;
  };
  const fachzeilen = () => [...(doc.querySelector("[data-fach]")?.children ?? [])].filter((zeile) => zeile.checkVisibility());
  const fachtexte = () => fachzeilen().map((zeile) => einzeilig(gesprocheneTexte(zeile).map(({ data }) => data).join(""))).filter(Boolean);
  const laesstSichZuEndeLesen = (el) => {
    const scrollt = doc.querySelector(".inhalt");
    const vorher = scrollt.scrollTop;
    const { overflowY } = doc.defaultView.getComputedStyle(scrollt);
    if (["auto", "scroll"].includes(overflowY)) scrollt.scrollTop += letztesZeichen(el).bottom - scrollt.getBoundingClientRect().bottom + GERUNDET_PX;
    const { left, right, top, bottom } = letztesZeichen(el);
    const gesehen = el.contains(doc.elementFromPoint((left + right) / 2, (top + bottom) / 2)) && innerhalb({ right, bottom }, scrollt);
    scrollt.scrollTop = vorher;
    return gesehen;
  };
  return {
    fach: () => (doc.querySelector("[data-fach]") ? fachtexte() : KEIN_FACH),
    vorgelesen: () => fachzeilen().filter((zeile) => !zeile.closest("[aria-hidden=true]")).map((zeile) => {
      const kopie = zeile.cloneNode(true);
      for (const stumm of kopie.querySelectorAll("[aria-hidden=true]")) stumm.remove();
      return einzeilig(kopie.textContent);
    }).filter(Boolean),
    neuestesWortZuSehen() {
      const wort = fachzeilen().flatMap(gesprocheneTexte).filter(({ data }) => data.trim()).at(-1);
      if (!wort) return null;
      const bereich = doc.createRange();
      bereich.setStart(wort, wort.data.trimEnd().length - 1);
      bereich.setEnd(wort, wort.data.trimEnd().length);
      const [zeichen, rand] = [bereich, doc.querySelector(".inhalt")].map((teil) => teil.getBoundingClientRect());
      return zeichen.top >= rand.top - GERUNDET_PX && zeichen.bottom <= rand.bottom + GERUNDET_PX;
    },
    inhalt: () => blaetter(doc.querySelector(".inhalt")).map((el) => einzeilig(el.textContent)),
    fussRechts() {
      const links = "[data-number-display], [data-duration-display]";
      return blaetter(doc.querySelector(".fuss")).filter((el) => !el.matches(links)).map((el) => `${el.closest("button") ? "Knopf" : "Text"}: ${einzeilig(el.textContent)}`);
    },
    schritteOffen: () => [...doc.querySelectorAll(".fuss button[aria-expanded]")].filter((el) => el.checkVisibility()).map((el) => el.getAttribute("aria-expanded")),
    nichtZuEndeLesbar() {
      if (!doc.querySelector("[data-fach]")) return KEIN_FACH;
      const verborgen = blaetter(doc.querySelector(".inhalt")).filter((el) => !laesstSichZuEndeLesen(el));
      return verborgen.map((el) => einzeilig(el.textContent).slice(0, 40));
    },
    ueberschriftGanzZuSehen() {
      const zeichen = letztesZeichen(doc.querySelector("h1"));
      return [doc.querySelector("h1"), doc.querySelector(".kopf")].every((el) => innerhalb(zeichen, el));
    },
    scrollstandPx: () => Math.round(doc.querySelector(".inhalt").scrollTop),
    kleinereZeilen() {
      const zeilen = blaetter(doc.querySelector("[data-fach]")).map((el) => ({ text: einzeilig(el.textContent), px: Number.parseFloat(doc.defaultView.getComputedStyle(el).fontSize) }));
      const groesste = Math.max(...zeilen.map(({ px }) => px));
      return zeilen.filter(({ px }) => px < groesste).map(({ text }) => text);
    },
    textwechsel() {
      const fach = doc.querySelector("[data-fach]");
      const [animation] = fach.getAnimations();
      if (!animation) return "keiner";
      const { currentTime } = animation;
      const deckkraftBei = (ms) => {
        animation.currentTime = ms;
        return Number(doc.defaultView.getComputedStyle(fach).opacity);
      };
      const [anfang, ende] = [deckkraftBei(0), deckkraftBei(animation.effect.getComputedTiming().endTime)];
      animation.currentTime = currentTime;
      if (anfang === ende) return "keiner";
      return ende < anfang ? "blendet aus" : "blendet ein";
    },
    hoehe: () => Math.round(doc.querySelector(".w").getBoundingClientRect().height),
    fussGanzZuSehen: () => innerhalb(doc.querySelector(".fuss").getBoundingClientRect(), doc.querySelector(".w")),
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
    buesteGrad: () => (drehung(doc.querySelector("[data-bueste]")) * 180) / Math.PI,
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

function wegschreiber(messe, lese) {
  const merke = (liste, wert) => { if (liste.at(-1) !== wert) liste.push(wert); };
  let spur = null;
  const beginne = () => { spur = { weg: [], linienweg: [], fachweg: [], groessterSprungPx: 0, hoehen: [], orte: [], neigungen: [], bilder: 0, letztePx: messe.fluegelPx() }; };
  beginne();
  return {
    beginne,
    schreibe() {
      const px = messe.fluegelPx();
      merke(spur.weg, messe.ort());
      merke(spur.linienweg, messe.linieDa() ? "da" : "keine");
      spur.groessterSprungPx = Math.max(spur.groessterSprungPx, Math.abs(px - spur.letztePx));
      if (px !== spur.letztePx) spur.bilder += 1;
      spur.letztePx = px;
      spur.orte.push(px);
      spur.hoehen.push(messe.hoehePx());
      spur.neigungen.push(messe.buesteGrad());
      merke(spur.fachweg, [lese.fach()].flat().join(": "));
    },
    bisher: () => ({
      weg: [...spur.weg],
      linienweg: [...spur.linienweg],
      fachweg: [...spur.fachweg],
      bilderImFlug: spur.bilder,
      fluegelHubPx: Math.max(...spur.hoehen) - Math.min(...spur.hoehen),
      fluegelSeitwaertsPx: Math.max(...spur.orte) - Math.min(...spur.orte),
      buesteSchwankungGrad: Math.max(...spur.neigungen) - Math.min(...spur.neigungen),
      groessterSprungPx: Math.round(spur.groessterSprungPx),
      abweichungVonDerGeradenPx: Math.round(Math.max(...spur.hoehen) - Math.min(...spur.hoehen)),
    }),
  };
}

function nachrichtenweg(karte, host, _meta) {
  const offen = { get_call_status: [], get_call_result: [] };
  host.addEventListener("message", ({ data }) => {
    if (data?.method !== "tools/call") return;
    const { name } = data.params;
    offen[name]?.push(data.id);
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
  const alsErgebnis = (inhalt) => ({ structuredContent: { call_id: "c1", ...inhalt }, _meta });
  const aelteste = (abfragen) => abfragen.shift();
  const neueste = (abfragen) => abfragen.pop();
  const antworte = (werkzeug, auf = aelteste) => async (inhalt) => {
    const id = auf(offen[werkzeug]);
    if (id === undefined) throw new Error(`Testaufbau: Keine Abfrage ${werkzeug} offen, auf die ${JSON.stringify(inhalt)} antworten könnte`);
    await sende(inhalt === "fehler" ? { id, error: { code: -32000, message: "denied" } } : { id, result: alsErgebnis(inhalt) });
  };
  return {
    abfragenAngekommen,
    placeCall: (inhalt) => sende({ method: "ui/notifications/tool-result", params: alsErgebnis(inhalt) }),
    antwort: antworte("get_call_status"),
    antwortAufNeuesteAbfrage: antworte("get_call_status", neueste),
    ergebnis: antworte("get_call_result"),
  };
}

function eingaben(doc, host) {
  const TASTEN = {
    Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
    Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
    Leertaste: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  };
  const HOECHSTENS_TABS = 10;
  const sende = (eingabe) => new Promise((angekommen) => {
    Object.assign(host, { eingabeAngekommen: angekommen });
    host.hermesKarteGemessen(JSON.stringify({ eingabe }));
  });
  const taste = (name) => sende(["keyDown", "keyUp"].map((type) => ["Input.dispatchKeyEvent", { type, ...TASTEN[name] }]));
  const knopf = (aufschrift) => {
    const gefunden = [...doc.querySelectorAll("button")].find((el) => el.checkVisibility() && el.textContent.trim() === aufschrift);
    if (!gefunden) throw new Error(`Auf der Karte ist kein Knopf „${aufschrift}“ zu sehen`);
    return gefunden;
  };
  const mitte = (el) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { x: (left + right) / 2, y: (top + bottom) / 2 };
  };
  const mitTaste = (name) => async (aufschrift) => {
    const ziel = knopf(aufschrift);
    for (let i = 0; i < HOECHSTENS_TABS && doc.activeElement !== ziel; i += 1) await taste("Tab");
    if (doc.activeElement !== ziel) throw new Error(`Der Knopf „${aufschrift}“ ist mit der Tabulatortaste nicht zu erreichen`);
    await taste(name);
  };
  return {
    async mausklick(aufschrift) {
      const ort = { ...mitte(knopf(aufschrift)), button: "left", clickCount: 1 };
      await sende(["mousePressed", "mouseReleased"].map((type) => ["Input.dispatchMouseEvent", { type, ...ort }]));
    },
    async fingertipp(aufschrift) {
      await sende([["Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [mitte(knopf(aufschrift))] }], ["Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }]]);
    },
    enter: mitTaste("Enter"),
    leertaste: mitTaste("Leertaste"),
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
    wegUndZurueckInEinerMeldung: () => karte.meldeWegUndZurueck(),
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

async function spieleAb(doc) {
  const karte = doc.defaultView;
  const { testuhr: uhr, bildMs, ablauf, meta, parent: host } = karte;
  const lese = lesegeraet(doc);
  const messe = messgeraet(doc);
  const spur = wegschreiber(messe, lese);
  const { abfragenAngekommen, placeCall, antwort, antwortAufNeuesteAbfrage, ergebnis } = nachrichtenweg(karte, host, meta);
  const text = (auswahl) => {
    const { textContent } = doc.querySelector(auswahl);
    return textContent.replace(/\s+/g, " ").trim();
  };
  const gesehen = {};
  const tu = {
    placeCall,
    antwort,
    antwortAufNeuesteAbfrage,
    ergebnis,
    ...sichtbarkeit(doc, host),
    ...eingaben(doc, host),
    abHier: spur.beginne,
    scrolle(px) {
      const scrollt = doc.querySelector(".inhalt");
      scrollt.scrollTop = px;
      if (Math.round(scrollt.scrollTop) !== px) throw new Error(`Testaufbau: Der Text lässt sich nicht um ${px} px scrollen, nur um ${scrollt.scrollTop} px`);
    },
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
        fach: lese.fach(),
        vorgelesen: lese.vorgelesen(),
        neuestesWortZuSehen: lese.neuestesWortZuSehen(),
        scrollstandPx: lese.scrollstandPx(),
        kleinereZeilen: lese.kleinereZeilen(),
        textwechsel: lese.textwechsel(),
        inhalt: lese.inhalt(),
        fussRechts: lese.fussRechts(),
        schritteOffen: lese.schritteOffen(),
        nichtZuEndeLesbar: lese.nichtZuEndeLesbar(),
        ueberschriftGanzZuSehen: lese.ueberschriftGanzZuSehen(),
        hoehe: lese.hoehe(),
        fussGanzZuSehen: lese.fussGanzZuSehen(),
      };
    },
  };
  await tu.warte(100);
  for (const [was, wert] of ablauf) await tu[was](wert);
  return gesehen;
}

const IM_BROWSER = [messgeraet, lesegeraet, wegschreiber, nachrichtenweg, eingaben, sichtbarkeit, spieleAb].join("\n");
const REITER = (stand) => `Object.defineProperty(document, "visibilityState", { configurable: true, value: ${JSON.stringify(stand)} });`;
const OHNE_ZEICHENFLAECHE = "HTMLCanvasElement.prototype.getContext = () => null;";

export async function spieleAnrufeAb(chrome, html, anrufe) {
  const faelle = anrufe.map(({ ablauf, bildMs = BILD_MS, breite = 440, bewegung, finger, meta = {}, reiter = "visible", zeichenflaeche = true }) => {
    const vorab = `<script>(${testuhrImBrowser})(${bildMs});(${meldetSichtbarkeitGesammelt})();globalThis.bildMs=${bildMs};globalThis.ablauf=${JSON.stringify(ablauf)};globalThis.meta=${JSON.stringify(meta)};${REITER(reiter)}${zeichenflaeche ? "" : OHNE_ZEICHENFLAECHE}</script>`;
    return { html: html.replace("<head>", () => `<head>${vorab}`), breite, bewegung, finger };
  });
  return zeigeKarten(chrome, faelle, `(doc) => {
${IM_BROWSER}
return spieleAb(doc);
}`);
}
