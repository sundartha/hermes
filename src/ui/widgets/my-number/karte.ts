interface Knoten {
  textContent: string | null;
  readonly firstChild: object | null;
  readonly classList: { toggle(name: string, an: boolean): unknown };
  readonly style: { animationDelay: string };
  setAttribute(name: string, wert: string): void;
  appendChild(kind: Knoten): unknown;
  removeChild(kind: object): unknown;
}

type Beobachter = new (rueckruf: () => void) => { observe(ziel: object, angaben: object): void };

interface Dokument {
  querySelector(auswahl: string): Knoten | null;
  createElement(tag: string): Knoten;
}

const TEXTAENDERUNG = { childList: true, characterData: true, subtree: true };
const SCHRITT_MS = 70;
const KEINE_NUMMER = "—";
const VORWAHL = /^(\+(?:1|7|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|[1-9]\d\d))(\d{6,})$/;
const LANGER_REST = 4;
const DREIER_REST = 3;
const ZWEIER_GRUPPE = 2;

export function gruppen(text: string | null): string[] {
  const roh = String(text).trim();
  if (!roh) return [KEINE_NUMMER];
  const teile = roh.split(/\s+/);
  if (teile.length > 1) return teile;
  const treffer = VORWAHL.exec(roh);
  if (!treffer) return [roh];
  const [, vorwahl = "", ziffern = ""] = treffer;
  const aus = [vorwahl];
  let rest = ziffern;
  while (rest.length > LANGER_REST) {
    aus.push(rest.slice(0, DREIER_REST));
    rest = rest.slice(DREIER_REST);
  }
  while (rest.length) {
    const laenge = rest.length === DREIER_REST ? DREIER_REST : ZWEIER_GRUPPE;
    aus.push(rest.slice(0, laenge));
    rest = rest.slice(laenge);
  }
  return aus;
}

function element(dokument: Dokument, auswahl: string): Knoten {
  const knoten = dokument.querySelector(auswahl);
  if (!knoten) throw new Error(`Karte ohne Element ${auswahl}`);
  return knoten;
}

export function nummerZeigen(dokument: Dokument, Beobachtung: Beobachter): void {
  const quelle = element(dokument, '[data-mcp="number"]');
  const ziel = element(dokument, ".nummer");
  function zeige(): void {
    const teile = gruppen(quelle.textContent);
    while (ziel.firstChild) ziel.removeChild(ziel.firstChild);
    ziel.setAttribute("aria-label", teile.join(" "));
    teile.forEach((gruppe, index) => {
      const huelle = dokument.createElement("span");
      const ziffern = dokument.createElement("i");
      huelle.setAttribute("aria-hidden", "true");
      ziffern.textContent = gruppe;
      ziffern.style.animationDelay = `${String(index * SCHRITT_MS)}ms`;
      huelle.appendChild(ziffern);
      ziel.appendChild(huelle);
    });
  }
  new Beobachtung(zeige).observe(quelle, TEXTAENDERUNG);
  zeige();
}

export function hinweisZeigen(dokument: Dokument, Beobachtung: Beobachter): void {
  const nummer = element(dokument, '[data-mcp="number"]');
  const stand = element(dokument, '[data-mcp="numberStatusText"]');
  const hinweis = element(dokument, ".hinweis");
  function zeige(): void {
    const hatNummer = String(nummer.textContent).trim() !== KEINE_NUMMER && String(nummer.textContent).trim() !== "";
    const hatStand = String(stand.textContent).trim() !== "";
    hinweis.classList.toggle("satz", hatNummer);
    hinweis.classList.toggle("stand", !hatNummer && hatStand);
  }
  new Beobachtung(zeige).observe(nummer, TEXTAENDERUNG);
  new Beobachtung(zeige).observe(stand, TEXTAENDERUNG);
  zeige();
}
