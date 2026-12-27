export interface Knoten {
  textContent: string | null;
  className: string;
  style: { animationDelay?: string };
  classList: { add(name: string): void };
  children: Iterable<Knoten>;
  firstChild: Knoten | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, wert: string): void;
  removeAttribute(name: string): void;
  appendChild(kind: object): unknown;
  removeChild(kind: object): unknown;
  insertBefore(kind: Knoten, vor: Knoten | null): unknown;
  querySelector(auswahl: string): Knoten | null;
}
