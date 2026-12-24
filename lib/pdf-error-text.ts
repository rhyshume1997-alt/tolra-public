/**
 * BOUNDARY (shared by modules 3, 4, 6 and 7): what to tell a person when a document's PDF or e-mail couldn't be made ready. Pure.
 * Inputs: whatever was thrown. Output: our own words as they are, else the plain PDF message (lib/download-pdf). It saves and sends nothing.
 */
import { pdfErrorMessage } from "@/lib/download-pdf";
import { ValidationError } from "@/lib/validation/schemas";

export const errorText = (err: unknown): string => (err instanceof ValidationError ? err.message : pdfErrorMessage(err));
