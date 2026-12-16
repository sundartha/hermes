export function istObjekt(wert: unknown): boolean {
  return typeof wert === "object" && wert !== null;
}

export function alsObjekt(wert: unknown): object | null {
  return typeof wert === "object" && wert !== null ? wert : null;
}

export function feld(wert: unknown, name: string): unknown {
  const objekt = alsObjekt(wert);
  return objekt ? Reflect.get(objekt, name) : undefined;
}
