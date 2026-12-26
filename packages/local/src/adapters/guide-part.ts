// What a session has to know of the host it runs in, beside batolin's guide (4.13 "guide 按宿主给",
// decision 0056): only what is different there, and only what was seen, or is batolin's own doing.
// Each built-in adapter has one in its directory (guide.ts); cli/guide-parts.ts gathers them.

export interface GuidePart {
  /** The host, as people call it. */
  title: string;
  /** For a session that runs `batolin` commands. */
  command: string;
  /** For one that has batolin's tool. */
  tool: string;
}

/** Said of a host where nothing is different: written out, so that a new host's is not forgotten. */
export const NOTHING_DIFFERENT = "Nothing is different here: all of the above holds.";
