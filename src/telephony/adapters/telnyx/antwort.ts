import { z } from "zod";

type Felder<T extends z.ZodRawShape> = z.ZodType<z.output<z.ZodObject<T>>, z.ZodTypeDef, unknown>;

export function felder<T extends z.ZodRawShape>(form: T): Felder<T> {
  const objekt = z.object(form);
  return objekt.or(
    z
      .unknown()
      .refine((wert) => wert !== null, "Telnyx: JSON null statt eines Objekts")
      .transform(() => objekt.parse({})),
  );
}

export async function antwortJson(res: { json: () => Promise<unknown> }): Promise<unknown> {
  return res.json().catch(() => ({}));
}
