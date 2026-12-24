import { KEINE_NUMMER, gruppen } from "../gemeinsam/rufnummer.ts";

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
