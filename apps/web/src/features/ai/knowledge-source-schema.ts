import { z } from "zod";
const text = z.string().min(1);
export const knowledgeSourceSchema = z.object({
  kind: z.literal("KNOWLEDGE"),
  entryId: text,
  fileId: text,
  versionId: text,
  library: z.enum(["COMPANY", "PERSONAL"]),
  title: text,
  filename: text,
  latestVersionNumber: z.number().int().positive().optional(),
  versionNumber: z.number().int().positive(),
  hit: z.object({
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
    heading: z.string().nullable(),
    page: z.number().int().positive(),
    paragraph: z.number().int().positive(),
    terms: z.array(z.string()),
    location: z
      .object({
        sheet: z.string().optional(),
        row: z.number().optional(),
        headerRow: z.number().optional(),
        slide: z.number().optional(),
        table: z.number().optional(),
      })
      .nullish(),
  }),
});
