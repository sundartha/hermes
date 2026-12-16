export function istObjekt(wert: unknown): boolean {
  return typeof wert === "object" && wert !== null;
}
