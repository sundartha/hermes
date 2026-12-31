const HALB = 2;

export const tafelImBild = ({ von, bis, zoomHoechstens = Infinity }, breite) => ({ "mitte": (von + bis) / HALB, "zoom": Math.min(breite / (bis - von), zoomHoechstens) });
