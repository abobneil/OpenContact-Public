import { DOMParser } from "@xmldom/xmldom";
import { Problem } from "./config.js";
export const xml = (value) =>
  String(value)
    .replace(
      /[&<>"']/g,
      (ch) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&apos;",
        })[ch],
    )
    .replace(/\r/g, "&#13;");
export function parse(raw) {
  if (!raw || /<!DOCTYPE|<!ENTITY/i.test(raw))
    throw new Problem("Invalid XML.");
  try {
    const parser = new DOMParser({
      locator: false,
      onError() {
        throw Error();
      },
    });
    // Bound tree construction before recursive DOM normalization.
    parser.domHandler = class extends parser.domHandler {
      depth = 0;
      elements = 0;
      startElement(...args) {
        if (++this.depth > 48 || ++this.elements > 100000) throw Error();
        super.startElement(...args);
      }
      endElement(...args) {
        this.depth--;
        super.endElement(...args);
      }
    };
    return parser.parseFromString(raw, "application/xml").documentElement;
  } catch {
    throw new Problem("Malformed XML.");
  }
}
