/**
 * Host half of the session-inbox bundle.
 *
 * Everything this plugin does is client-side (the reminder state lives in the
 * browser, next to the completion badge it mirrors), so the host row exists
 * only to make the Client module of the same package part of the Web boot
 * graph. Keep it free of side effects.
 */
export function apply() {}
