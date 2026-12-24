import { z } from "zod";

const NAME_MAX = 120;
const VERTRAG_MAX = 300;
const EMAIL_MAX = 254;
const EMAIL_FORM = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;

const einzeilig = (max: number) =>
  z
    .string()
    .transform((text) => text.replace(/[\s\p{Cc}]+/gu, " ").trim())
    .pipe(z.string().min(1).max(max));

export const ERKLAERUNG = z.object({
  name: einzeilig(NAME_MAX),
  vertrag: einzeilig(VERTRAG_MAX),
  email: einzeilig(EMAIL_MAX).refine((email) => EMAIL_FORM.test(email)),
  sprache: z.enum(["de", "en"]).catch("de"),
});

export type Erklaerung = z.output<typeof ERKLAERUNG>;

export interface Widerruf extends Erklaerung {
  id: string;
  eingegangenAt: Date;
  rueckgaengigSchluessel: string;
}
