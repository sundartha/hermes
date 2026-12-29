function istNichtLeererString(wert: unknown): boolean {
  return typeof wert === "string" && wert !== "";
}

export function calleeIsOwner({ to, ownNumber }: { to: unknown; ownNumber: unknown }): boolean {
  return istNichtLeererString(to) && istNichtLeererString(ownNumber) && to === ownNumber;
}
