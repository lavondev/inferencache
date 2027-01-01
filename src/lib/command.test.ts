import { expect, test } from "vitest";
import { HANDOFF_MAILTO, HANDOFF_SUBJECT, HANDOFF_TEXT, RUN_COMMAND } from "./command";

test("the emailed message survives the mailto link, with the command on its own line", () => {
  // Mail apps decode percent escapes only, so a "+" for a space would show up in the message.
  const query = HANDOFF_MAILTO.slice("mailto:?".length);
  const fields = Object.fromEntries(query.split("&").map((pair) => pair.split("=").map(decodeURIComponent)));

  expect(fields.subject).toBe(HANDOFF_SUBJECT);
  expect(fields.body.replaceAll("\r\n", "\n")).toBe(HANDOFF_TEXT);
  expect(fields.body.split("\r\n")).toContain(RUN_COMMAND);
});
