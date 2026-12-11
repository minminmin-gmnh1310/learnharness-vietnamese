/** Keeps changing request guidance at the end of the system instructions
 * and lets Anthropic-compatible transports mark the stable prefix. */
export const DYNAMIC_GUIDANCE_BOUNDARY = "\n\n---\n\n# Current session guidance\n\n";
