// Prototype flags: off unless a build sets them, so a normal build behaves exactly as the release.

/**
 * Idea 2 of docs/ideas/NEXT.md (docs/ideas/COUNTIN_PROTOTYPE.md): A and B snap to a beat when set
 * within a fifth of a beat of one, and a "Count-in" box under the metronome. On only in a build
 * made with VITE_PROTO_COUNTIN=1.
 */
export const PROTO_COUNTIN: boolean = import.meta.env.VITE_PROTO_COUNTIN === "1";
