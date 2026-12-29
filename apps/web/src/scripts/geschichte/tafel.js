const HALB = 2;

export const tafelImBild = ({ von, bis }, breite) => ({ "mitte": (von + bis) / HALB, "zoom": breite / (bis - von) });
