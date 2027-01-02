export interface Besitzlage {
  eigene: string;
  lebende: string[] | null;
}

export function arbeitGehoertLebenderFremder(
  besitzer: string | null | undefined,
  { eigene, lebende }: Besitzlage,
): boolean {
  if (!besitzer || besitzer === eigene) return false;
  return Array.isArray(lebende) && lebende.includes(besitzer);
}
