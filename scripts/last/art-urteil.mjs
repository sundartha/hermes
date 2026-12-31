export function beurteile(ausgang, abgelegt) {
  if (ausgang === "skipped") return { urteil: "nicht gestartet", gruende: [] };
  if (abgelegt === undefined) return { urteil: "abgebrochen", gruende: ["kein Ergebnis"] };
  if (abgelegt.abbruch !== undefined) return { urteil: "abgebrochen", gruende: [abgelegt.abbruch] };
  const { ergebnis, urteil, verlauf } = abgelegt;
  if (urteil.gruen && ausgang !== "success") {
    return { urteil: "abgebrochen", gruende: ["kein Ergebnis aus diesem Versuch: Der Job endete nicht grün, das abgelegte Ergebnis ist aber grün"] };
  }
  const farbe = urteil.gruen ? "grün" : "rot";
  if (ergebnis.gueltig !== false) return { urteil: farbe, gruende: urteil.gruende, ergebnis, verlauf };
  return { urteil: `${farbe}, aber Messung ungültig`, gruende: [...urteil.gruende, `ungültig: ${ergebnis.grund}`], ergebnis, verlauf };
}
