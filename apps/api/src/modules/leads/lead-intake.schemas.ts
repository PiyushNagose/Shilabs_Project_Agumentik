import { z } from "zod";
import { createCompanySchema } from "../companies/company.schemas.js";
import { createContactSchema } from "../contacts/contact.schemas.js";
import { createLeadSchema } from "./lead.schemas.js";

const existingRecord = z.object({ id: z.string().trim().min(1) }).strict();
const newContact = createContactSchema
  .omit({ companyId: true, doNotContact: true })
  .strict()
  .superRefine((value, context) => {
    if (!value.email && !value.phone && !value.whatsappId) {
      context.addIssue({ code: "custom", message: "Provide an email, phone or WhatsApp number." });
    }
    if (value.preferredChannel === "WHATSAPP" && !value.whatsappId) {
      context.addIssue({
        code: "custom",
        path: ["whatsappId"],
        message: "Provide a WhatsApp number for the preferred channel."
      });
    }
  });

export const leadIntakeSchema = createLeadSchema
  .omit({ companyId: true, contactId: true })
  .extend({
    idempotencyKey: z.string().trim().min(8).max(200),
    estimatedValue: z
      .union([z.string(), z.number()])
      .transform(String)
      .pipe(
        z
          .string()
          .regex(
            /^\d{1,10}(?:\.\d{1,2})?$/u,
            "Enter a valid non-negative amount with up to two decimal places."
          )
      )
      .nullable()
      .optional(),
    company: z.union([existingRecord, createCompanySchema.strict()]),
    contact: z.union([existingRecord, newContact])
  })
  .strict();

export type LeadIntakeInput = z.infer<typeof leadIntakeSchema>;
