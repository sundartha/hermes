export function fasseZusammen(proben) {
  const rote = proben.filter((eintrag) => eintrag.ergebnis !== "gruen");
  if (rote.length === 0) return { ergebnis: "gruen", grund: "alle Proben gruen" };
  return {
    ergebnis: "rot",
    grund: `rote Proben: ${rote.map((eintrag) => eintrag.probe).join(", ")}`,
  };
}
