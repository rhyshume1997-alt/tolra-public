/**
 * BOUNDARY (shared): the error thrown for bad user input, on its own. Inputs: the message. Outputs: the class.
 * Must not change: the message is written for users, so it is safe to show as is. There is one class: lib/validation/schemas hands out this same
 * one, so `instanceof` holds whichever file it was imported from. Nothing is imported here: every page's first download includes it, and the
 * validation library (zod) that schemas.ts needs must not come with it.
 */
export class ValidationError extends Error {}
