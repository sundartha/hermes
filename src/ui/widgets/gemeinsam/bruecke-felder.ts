import { alsObjekt, feld } from "./ist-objekt.ts";

const LINE_CLASS = "turn";

const ROW_CLASS = "row";
const CELL_CLASS = "cell";
const ROW_FIELDS_ATTR = "data-mcp-row";
const FIELD_ATTR = "data-field";
const FIELD_SEP = ",";

const ROW_TOKEN_KEYS: Record<string, Record<string, string>> = {
  direction: { outbound: "Outbound", inbound: "Inbound" },
  status: {
    completed: "Completed",
    failed: "Failed",
    cancelled: "Cancelled",
    queued: "Waiting for a line",
    dialing: "Placing call",
    in_progress: "In call",
  },
};
const ROW_TOKEN_UNKNOWN_KEYS: Record<string, string> = { status: "Result unknown" };
const I18N_ATTR = "data-i18n";

export interface Knoten {
  firstChild: object | null;
  className: string;
  textContent: string | null;
  removeChild(kind: object): unknown;
  appendChild(kind: object): unknown;
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, wert: string): void;
}

export interface Dokument {
  defaultView?: object | null;
  createElement(name: string): Knoten;
  querySelectorAll(auswahl: string): Iterable<Knoten>;
}

interface MitAttributen {
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, wert: string): void;
}

function text(wert: unknown): string {
  return String(wert);
}

function attributSetzen(knoten: MitAttributen, name: string, wert: string): void {
  if (typeof knoten.setAttribute === "function") knoten.setAttribute(name, wert);
}

export function renderLines(doc: Dokument, container: Knoten, lines: unknown[]): void {
  while (container.firstChild) container.removeChild(container.firstChild);
  for (const line of lines) {
    const div = doc.createElement("div");
    div.className = LINE_CLASS;
    div.textContent = text(line);
    container.appendChild(div);
  }
}

export function rowFields(container: MitAttributen): string[] {
  const raw = typeof container.getAttribute === "function" ? container.getAttribute(ROW_FIELDS_ATTR) : null;
  if (!raw) return [];
  return raw.split(FIELD_SEP).map((eintrag) => eintrag.trim()).filter(Boolean);
}

function tokenKey(field: string, value: string): string | null {
  const keys = ROW_TOKEN_KEYS[field];
  if (!keys) return null;
  return Object.hasOwn(keys, value) ? (keys[value] ?? null) : (ROW_TOKEN_UNKNOWN_KEYS[field] ?? null);
}

function translateKey(doc: Dokument, key: string): string {
  const i18n = feld(doc.defaultView, "HermesI18n");
  const uebersetze = feld(i18n, "uebersetze");
  if (typeof uebersetze !== "function") return key;
  const ergebnis: unknown = Reflect.apply(uebersetze, i18n, [key]);
  return text(ergebnis);
}

function renderCell(doc: Dokument, field: string, value: unknown): Knoten {
  const cell = doc.createElement("span");
  cell.className = CELL_CLASS;
  attributSetzen(cell, FIELD_ATTR, field);
  if (value === null || value === undefined) {
    cell.textContent = "";
    return cell;
  }
  const key = tokenKey(field, text(value));
  if (key) attributSetzen(cell, I18N_ATTR, key);
  cell.textContent = key ? translateKey(doc, key) : text(value);
  return cell;
}

export function renderRows(doc: Dokument, container: Knoten, items: unknown[]): void {
  const fields = rowFields(container);
  while (container.firstChild) container.removeChild(container.firstChild);
  for (const item of items) {
    const row = doc.createElement("div");
    row.className = ROW_CLASS;
    for (const field of fields) row.appendChild(renderCell(doc, field, feld(item, field)));
    container.appendChild(row);
  }
}

export function applyField(doc: Dokument, key: string, value: unknown): void {
  const nodes = doc.querySelectorAll('[data-mcp="' + key + '"]');
  for (const element of nodes) {
    if (Array.isArray(value)) {
      if (rowFields(element).length) renderRows(doc, element, value);
      else renderLines(doc, element, value);
    } else {
      element.textContent = text(value);
    }
  }
}

export function bind(doc: Dokument, data: object): void {
  const werte = alsObjekt(data) ?? {};
  for (const key of Object.keys(werte)) {
    const value = feld(werte, key);
    if (value === null || value === undefined) continue;
    applyField(doc, key, value);
  }
}
