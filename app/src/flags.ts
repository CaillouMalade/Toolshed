// Prototype flags: off unless a build sets them, so a normal build behaves exactly as the release.
// v0.5.0-beta.1 sets them in vite.config.ts (BETA_FLAGS) for its builds; VITE_<flag>=0 turns one off.

/**
 * Idea 2 of docs/ideas/NEXT.md (docs/ideas/COUNTIN_PROTOTYPE.md): A and B snap to a beat when set
 * within a fifth of a beat of one, and a "Count-in" box under the metronome. On only in a build
 * made with VITE_PROTO_COUNTIN=1 (the beta's builds are: vite.config.ts).
 */
export const PROTO_COUNTIN: boolean = import.meta.env.VITE_PROTO_COUNTIN === "1";
