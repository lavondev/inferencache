import { track } from "@vercel/analytics";

/** Vercel drops an event whose value is longer than 255 characters. */
const MAX_VALUE = 200;

/** Someone copied a command: with the button, or by selecting the text. `placement` says where on the page. */
export function trackCopy(command: string, placement: string, method: "button" | "selection" = "button") {
  track("Copy command", { command: command.slice(0, MAX_VALUE), placement, method });
}

/** Someone on a phone sent the command on. An email counts when the draft opens; we can't see whether it was sent. */
export function trackHandoff(placement: string, method: "share" | "email") {
  track("Send to computer", { placement, method });
}
