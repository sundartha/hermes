export const KEINE_NUMMER = "—";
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

const NUR_NUMMER = /^\+[\d ]+$/;

interface Feld {
  textContent: string | null;
  setAttribute(name: string, wert: string): void;
}

export function rufnummerGliedern(feld: Feld): void {
  const roh = String(feld.textContent).trim();
  if (!roh) return;
  const text = gruppen(roh).join(" ");
  const ziel = feld;
  if (ziel.textContent !== text) ziel.textContent = text;
  if (NUR_NUMMER.test(text)) ziel.setAttribute("data-rufnummer", "");
}

type Beobachter = new (rueckruf: () => void) => { observe(ziel: object, angaben: object): void };

export function rufnummerBeobachten(feld: Feld, Beobachtung: Beobachter): void {
  const gliedern = (): void => {
    rufnummerGliedern(feld);
  };
  new Beobachtung(gliedern).observe(feld, { childList: true, characterData: true, subtree: true });
  gliedern();
}
