const isSideways = ({ width, height }) => width > height;

export function istGedreht(vorher, nachher) {
  return vorher.width !== nachher.width && isSideways(vorher) !== isSideways(nachher);
}

export function naechsterZurMitte(kaesten, mitte) {
  const distances = kaesten.map(({ top, bottom }) => Math.max(top - mitte, mitte - bottom, 0));
  return distances.lastIndexOf(Math.min(...distances));
}
