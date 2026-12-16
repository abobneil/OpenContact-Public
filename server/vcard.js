import { digest } from "./config.js";

// vCard 3.0 lines fold at 75 octets, never in the middle of a UTF-8 sequence.
function fold(line) {
  let bytes = 0,
    result = "";
  for (const ch of line) {
    const size = Buffer.byteLength(ch);
    if (bytes + size > 75) {
      result += "\r\n ";
      bytes = 1;
    }
    bytes += size;
    result += ch;
  }
  return result;
}
const escapeText = (value) =>
  String(value ?? "")
    .replace(/[\x00-\x09\x0b\x0c\x0e-\x1f]/g, "")
    .replace(/[\\;,]/g, "\\$&")
    .replace(/\r\n?|\n/g, "\\n");
export function card(person) {
  const uid = digest("opencontact/" + person.id);
  const lines = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    "UID:" + uid,
    "FN:" + escapeText(person.displayName),
    "N:" +
      escapeText(person.surname) +
      ";" +
      escapeText(person.givenName) +
      ";;;",
  ];
  function field(k, v) {
    if (v) lines.push(k + ":" + escapeText(v));
  }
  field("EMAIL;TYPE=INTERNET,WORK", person.mail);
  for (const number of person.businessPhones || [])
    field("TEL;TYPE=WORK,VOICE", number);
  field("TEL;TYPE=CELL,VOICE", person.mobilePhone);
  if (person.companyName || person.department)
    lines.push(
      "ORG:" +
        escapeText(person.companyName) +
        ";" +
        escapeText(person.department),
    );
  field("TITLE", person.jobTitle);
  field("NOTE", person.officeLocation && "Office: " + person.officeLocation);
  lines.push("END:VCARD");
  const text = lines.map(fold).join("\r\n") + "\r\n";
  return { file: uid + ".vcf", text, etag: '"' + digest(text) + '"' };
}
export function collection(books) {
  const result = new Map();
  for (const book of books)
    for (const person of book.contacts) {
      if (!result.has(person.id)) result.set(person.id, card(person));
    }
  return new Map(
    [...result.values()]
      .map((item) => [item.file, item])
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}
