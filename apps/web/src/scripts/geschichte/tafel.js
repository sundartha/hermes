const HALB = 2;

export function tafelImBild(gruppen, breite) {
  const passende = gruppen.find(({ von, bis, abZoom }) => breite >= abZoom * (bis - von));
  const { von, bis } = passende ?? gruppen.at(-1);
  return { "mitte": (von + bis) / HALB, "zoom": Math.min(1, breite / (bis - von)) };
}
