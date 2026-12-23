import { describe, expect, it } from "vitest";
import { readDraft } from "./read-draft.ts";

const head = "From: ada@example.com\r\nTo: grace@example.com\r\nSubject: Friday\r\n";
const draft = (extra = "", body = "Hello") => Buffer.from(`${head}${extra}\r\n${body}\r\n`);
const to = (line: string) => readDraft(Buffer.from(`From: ada@example.com\r\nTo: ${line}\r\n\r\nx\r\n`)).to;
const mixed = (body: string, more = "") => draft(`Content-Type: multipart/mixed; boundary="b"\r\n${more}`, body);
const refused = "Send it from your mail program.";

describe("who gets it", () => {
  it("is read whole, whatever the name says", () => {
    expect(to('"A, <x@example.org>" <a@example.com>,\r\n =?utf-8?Q?Zo=C3=AB?= <zoe@example.com>, b@example.com')).toEqual([{ name: "A, <x@example.org>", address: "a@example.com" }, { name: "Zoë", address: "zoe@example.com" }, { name: "", address: "b@example.com" }]);
    // A comma that is only there once the name is decoded separates nobody.
    expect(to("=?utf-8?B?YSwgZXZpbEBleGFtcGxlLm9yZw==?= <a@example.com>")).toEqual([{ name: "a, evil@example.org", address: "a@example.com" }]);
    expect(to("")).toEqual([]);
  });
  it.each(["a@example.com b@example.org", "a@example.com <b@example.org>", "Friends: a@example.com, b@example.com;", "a@example.com (b@example.org)", "a@example.com,,b@example.com", "<a@example.com", '"a <a@example.com>', "gr\u0430ce@example.com", "a", "a@b@c"])("is refused when it can be read in two ways: %s", (line) => {
    expect(() => to(line)).toThrow(refused);
  });
  it("comes from every Bcc line, and none of them goes out", () => {
    const read = readDraft(draft("bcc: c@example.com,\r\n\td@example.com\r\nX-A: 1\r\nBCC: e@example.com\r\n", "Bcc: this is text"));
    expect(read.bcc.map(({ address }) => address)).toEqual(["c@example.com", "d@example.com", "e@example.com"]);
    expect(read.outgoing.toString()).toBe(`${head}X-A: 1\r\n\r\nBcc: this is text\r\n`);
  });
});

describe("what programs could read differently", () => {
  it.each([
    ["a second subject", draft("Subject: Other\r\n")], ["a space before the colon", draft("Bcc : c@example.com\r\n")], ["a line without a name", draft("nonsense\r\n")], ["an empty line that goes on", draft("X-A: 1\r\n \r\n")],
    ["a single line feed", draft("", "one\ntwo")], ["a single carriage return", draft("", "one\r.\rtwo")], ["no end of the header", Buffer.from(head)], ["no sender", Buffer.from("To: a@example.com\r\n\r\nx")], ["two senders", Buffer.from("From: a@example.com, b@example.com\r\n\r\nx")],
    ["an unknown encoding", draft("Content-Transfer-Encoding: x-own\r\n")], ["base64 that goes on after its end", draft("Content-Transfer-Encoding: base64\r\n", "SGk=SGk=")], ["letters that its character set does not have", Buffer.concat([draft("Content-Type: text/plain; charset=utf-8\r\n"), Buffer.from([0xff, 13, 10])])],
    ["parts without an end", mixed("--b\r\n\r\nx")], ["parts without a mark between them", draft("Content-Type: multipart/mixed\r\n")], ["a mark that only begins like one", mixed("--b\r\n\r\nx\r\n--bc\r\n\r\ny\r\n--b--")], ["packed parts", mixed("--b\r\n\r\nx\r\n--b--", "Content-Transfer-Encoding: base64\r\n")],
    ["a mark in pieces", draft('Content-Type: multipart/mixed; boundary*0="b"; boundary="c"\r\n', "--c\r\n\r\nx\r\n--c--")], ["more than 200 parts", mixed(`${"--b\r\n\r\nx\r\n".repeat(201)}--b--`)],
    ["parts nested without end", draft('Content-Type: multipart/mixed; boundary="0"\r\n', Array.from({ length: 40 }, (_, at) => `--${at}\r\nContent-Type: multipart/mixed; boundary="${at + 1}"\r\n`).join("\r\n"))],
  ])("%s", (_what, bytes) => { expect(() => readDraft(bytes)).toThrow(refused); });
});

describe("what is in it", () => {
  it("is every text in its order, decoded, and everything else as a file", () => {
    const part = (lines: string, body: string) => `--b\r\n${lines}\r\n${body}\r\n`;
    const read = readDraft(mixed([
      part("", "plain"), part("Content-Type: text/html; charset=iso-8859-1\r\nContent-Transfer-Encoding: quoted-printable\r\n", "<p>Gr=FC=\r\n=DFe</p>"), part("Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n", "w6TDtg0KeA=="),
      part("Content-Type: text/plain\r\nContent-Disposition: attachment; filename*0*=utf-8''Pl%C3%A4; filename*1=\"n.txt\"\r\n", "abc"), part("Content-Type: image/png; name=\"a.png\"\r\nContent-Disposition: inline; filename=\"b.exe\"\r\nContent-Transfer-Encoding: base64\r\n", "AAAA"), part("Content-Type: text/calendar\r\n", "BEGIN"),
      "--b\r\nContent-Type: multipart/alternative; boundary=\"in\"\r\n\r\n--in\r\n\r\ninner\r\n--in--\r\n",
    ].join("").replaceAll("--b\r\n", "--b \r\n") + "--b--"));
    expect(read.texts).toEqual([{ html: false, text: "plain" }, { html: true, text: "<p>Grüße</p>" }, { html: false, text: "äö\nx" }, { html: false, text: "inner" }]);
    expect(read.files).toEqual([{ name: "Plän.txt", bytes: 3 }, { name: "b.exe, also called a.png", bytes: 3 }, { name: "part 6 (text/calendar)", bytes: 5 }]);
  });
  it("is also what stands between and around the parts, and header lines nobody shows", () => {
    const read = readDraft(mixed("before\r\n--b\r\nX-Part: one\r\n\r\nx\r\n--b--\r\nafter", "X-Note: =?utf-8?Q?a=0Ab?=\r\nReferences: <a@b> not an id\r\n"));
    expect(read.aside).toEqual(["before", "after"]);
    expect(read.further).toEqual(["x-note: a\nb", "references: <a@b> not an id", "x-part: one"]);
  });
  it("is read in a moment, however it is written", () => {
    for (const line of [`"${"a".repeat(90_000)}`, " ".repeat(90_000), `${"<".repeat(90_000)}`, "=?utf-8?Q?a?= ".repeat(6000), "a ".repeat(45_000)]) try { to(line); } catch { /* refused is fine */ }
    for (const body of ["=".repeat(5_000_000), `=${" ".repeat(5_000_000)}`, "\r\n--".repeat(1_000_000)]) try { readDraft(mixed(body, "")); readDraft(draft("Content-Transfer-Encoding: quoted-printable\r\n", body)); } catch { /* the same */ }
    expect(to("a@example.com")).toHaveLength(1);
  });
});
