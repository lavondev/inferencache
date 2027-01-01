/** The command the site asks people to run, and the message that carries it from a phone to a computer. */

export const RUN_COMMAND = "npx @inferencache/cache dashboard --open";

/** Tagged, so a visit that started on a phone shows up as one in the analytics. */
const HANDOFF_URL = "https://inferencache.com/?utm_source=phone&utm_medium=handoff";

export const HANDOFF_SUBJECT = "Run Inferencache on your computer";

export const HANDOFF_TEXT = [
  "Paste this into the terminal on your computer to see where your coding agent wastes tokens:",
  RUN_COMMAND,
  `It needs Node.js 20 or newer. More: ${HANDOFF_URL}`,
].join("\n\n");

/** An email with no recipient: the visitor fills in their own address, and the site never sees it. */
export const HANDOFF_MAILTO = `mailto:?subject=${encodeURIComponent(HANDOFF_SUBJECT)}&body=${encodeURIComponent(
  // Mail apps expect CRLF line breaks in a mailto body.
  HANDOFF_TEXT.replaceAll("\n", "\r\n")
)}`;
