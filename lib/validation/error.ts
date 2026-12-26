// Shared UI errors carry user-safe messages. Keep one error identity without loading the form schemas.
/** Thrown for bad user input. The message is written for users, so it is safe to show as is. */
export class ValidationError extends Error {}
