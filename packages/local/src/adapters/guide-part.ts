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
  /**
   * For a person in their terminal, in each language (decision 0054): how the host is taken in, what
   * to say to a session, what they will be asked, what it costs, what does not work. Its first line
   * is its heading. From the getting-started guide; what was not tried is said to be so. The Chinese
   * has before it the hash of the English it was made from (cli/words/catalogue.ts).
   */
  person: { readonly en: string; readonly zh: readonly [of: string, text: string] };
}

/** Said of a host where nothing is different: written out, so that a new host's is not forgotten. */
export const NOTHING_DIFFERENT = "Nothing is different here: all of the above holds.";
