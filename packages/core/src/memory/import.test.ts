import { type Memory, MemoryDraft } from "@newharness/protocol";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { asMarkdown, judge, readFiles, readList } from "./import.ts";

const texts = (text: string) => readList(text).map((item) => item.text);
const file = (name: string, text: string) => readFiles(name, strToU8(text));
const zip = (files: Record<string, string>) => readFiles("memories.zip", zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)]))));
const memory = (text: string, more: Partial<Memory> = {}): Memory => ({ id: text, version: 1, text, createdAt: "2025-03-14T12:00:00.000Z", conversationId: null, conversationTitle: "", source: null, importId: null, ...more });
const states = (lines: string[], memories: string[] = []) => judge(lines.map((text) => ({ text, at: null })), memories.map((text) => memory(text))).map((draft) => draft.state);

const nothing = "Nothing in this looks like a memory. Paste a list with one fact on each line.";
const noList = "That JSON holds no list of memories.";
const chats = "This file holds chats, not memories. Chats cannot be brought over. Ask the other assistant for a list with the text above.";
const wrongFile = "Choose a .txt, .md, .json or .zip file of at most 5 MB.";
const tooMuch = "That archive holds more than 200 files, or files that are too large.";

describe("a list as text", () => {
  it.each(["-", "*", "+", "•", "1.", "1)", "12.", "[ ]", "[x]", "- [ ]", "- [x]", "1. [X]"])("takes the mark %s away", (mark) => {
    expect(texts(`${mark} The user lives in Graz.\n${mark} The user has a dog.`)).toEqual(["The user lives in Graz.", "The user has a dog."]);
  });
  it("understands a date in round and square brackets, at the end and at the beginning", () => {
    expect(readList("- The user lives in Graz. (2025-03-14)\n- The user has a dog [2025-03-15]\n- (2025-03-16) The user likes tea\n[2025-03-17] - The user sails at sea")).toEqual([
      { text: "The user lives in Graz.", at: "2025-03-14" }, { text: "The user has a dog", at: "2025-03-15" }, { text: "The user likes tea", at: "2025-03-16" }, { text: "The user sails at sea", at: "2025-03-17" },
    ]);
  });
  it("leaves a day that is not in the calendar where it stands", () => {
    expect(readList("- The user lives in Graz (2025-02-30)")).toEqual([{ text: "The user lives in Graz (2025-02-30)", at: null }]);
  });
  it("drops headings, and puts them in front of what is too short to make sense alone", () => {
    expect(texts("# About me\n\n## Diet\n- vegetarian\n- The user eats no nuts\n\n## Work ##\nnurse")).toEqual(["Diet: vegetarian", "The user eats no nuts", "Work: nurse"]);
    expect(texts("**Diet**\n- vegetarian\n\nPets:\n- a cat")).toEqual(["Diet: vegetarian", "Pets: a cat"]);
  });
  it("keeps a whole sentence in bold", () => {
    expect(texts("**The user is allergic to nuts**\n- The user has a dog.")).toEqual(["**The user is allergic to nuts**", "The user has a dog."]);
  });
  it("reads a list inside a list", () => {
    expect(texts("## Food\n- Diet\n  - vegetarian\n  - no nuts\n- The user has two cats\n  - The older one is called Mia\n- Drinks:\n    1. tea")).toEqual(["Diet: vegetarian", "Diet: no nuts", "The user has two cats", "The older one is called Mia", "Drinks: tea"]);
  });
  it("puts a line that goes on back together", () => {
    expect(texts("- The user lives in Graz\n  with two cats.\n- The user sails.")).toEqual(["The user lives in Graz with two cats.", "The user sails."]);
  });
  it("keeps a line without a mark below a list apart, unless the line above was broken to fit a width", () => {
    expect(texts("- The user sails.\nThe user has a dog.")).toEqual(["The user sails.", "The user has a dog."]);
    expect(texts("- The user lives in the old town of Graz together with\ntwo cats.")).toEqual(["The user lives in the old town of Graz together with two cats."]);
  });
  it("keeps the date of an item that is put in front of another", () => {
    expect(readList("- Moved (2024-01-01)\n  - to Graz\n  - by train (2024-01-02)")).toEqual([{ text: "Moved: to Graz", at: "2024-01-01" }, { text: "Moved: by train", at: "2024-01-02" }]);
  });
  it("reads what stands in a code block, and leaves its marks out", () => {
    expect(texts("Here is the list:\n\n```markdown\n- The user lives in Graz.\n- The user has a dog.\n```")).toEqual(["The user lives in Graz.", "The user has a dog."]);
  });
  it("drops a line that only says there is more", () => {
    expect(texts("- The user lives in Graz.\nMORE\n")).toEqual(["The user lives in Graz."]);
    expect(texts("- The user wants MORE\n- The user sails at sea")).toEqual(["The user wants MORE", "The user sails at sea"]);
  });
  it("takes lines without marks as one fact each", () => {
    expect(texts("The user lives in Graz\r\nThe user has a dog\r\n")).toEqual(["The user lives in Graz", "The user has a dog"]);
  });
  it("removes characters that cannot be seen or that turn the writing around", () => {
    expect(texts("\uFEFF\u200B- The us\u200Ber lives\u202E in\u0007 Graz\u00AD.\u{E0041}\t  Yes.")).toEqual(["The user lives in Graz. Yes."]);
  });
  it("says so when there is nothing in it", () => {
    for (const text of ["", " \n\n", "```\n```", "# Only a heading", "- \n- ---", "MORE"]) expect(() => readList(text), text).toThrow(nothing);
  });
});

describe("long text", () => {
  const sentence = "The user went to the market on a rainy day and bought apples. ";
  it("is cut at the ends of sentences", () => {
    const pieces = texts(sentence.repeat(30));
    expect(pieces.length).toBeGreaterThan(3);
    expect(pieces.every((piece) => piece.length <= 500 && piece.endsWith("apples."))).toBe(true);
    expect(pieces.join(" ")).toBe(sentence.repeat(30).trim());
  });
  it("is cut at a space where no sentence ends, and at 500 where there is no space", () => {
    const words = texts("word ".repeat(300));
    expect(words.every((piece) => piece.length <= 500 && /^word( word)*$/.test(piece))).toBe(true);
    expect(texts("a".repeat(1200)).map((piece) => piece.length)).toEqual([500, 500, 200]);
    // A letter that takes two places stays whole.
    expect(texts(`a${"😀".repeat(600)}`).every((piece) => piece.isWellFormed() && piece.length <= 500)).toBe(true);
  });
  it("is not cut within a password, where neither half would look like one", () => {
    for (const secret of ["password is hunter22", "4111 1111 1111 1111"]) for (let before = 230; before < 250; before++) {
      const drafts = judge(readList(`${"x ".repeat(before)}${secret} ${"y ".repeat(300)}`), []);
      expect(drafts.find((draft) => draft.text.includes(secret))?.state, `${secret} after ${before}`).toBe("secret");
    }
  });
  it("comes to an end when every place to cut looks like a password", () => {
    const run = `${"pin is a ".repeat(56)}${"-".repeat(600)}`;
    const pieces = texts(run.repeat(5));
    expect(pieces.every((piece) => piece.length <= 500)).toBe(true);
    expect(pieces.join("").replaceAll(" ", "")).toBe(run.repeat(5).replaceAll(" ", ""));
  });
  it("as one item of a list or of JSON is cut the same way, and one of up to 2,000 characters is left whole", () => {
    const long = sentence.repeat(50).slice(0, 3000);
    for (const pieces of [texts(`- ${long}`), texts(JSON.stringify([long]))]) {
      expect(pieces.length).toBeGreaterThan(5);
      expect(pieces.every((piece) => piece.length <= 500)).toBe(true);
    }
    expect(texts(`- ${"b".repeat(1999)}`)).toEqual(["b".repeat(1999)]);
  });
});

describe("JSON", () => {
  const both = [{ text: "The user lives in Graz.", at: "2025-03-14" }, { text: "The user has a dog.", at: null }];
  it("is a list of texts", () => {
    expect(file("a.json", JSON.stringify(["The user lives in Graz. (2025-03-14)", "The user has a dog."]))).toEqual(both);
  });
  it.each(["text", "memory", "content", "fact"])("is a list of things with the text in %s", (key) => {
    expect(file("a.json", JSON.stringify([{ [key]: "The user lives in Graz.", created_at: "2025-03-14T08:00:00Z" }, { [key]: "The user has a dog." }]))).toEqual(both);
  });
  it.each(["created_at", "createdAt", "updated_at", "date", "at"])("has the date in %s", (key) => {
    expect(file("a.json", JSON.stringify([{ text: "The user lives in Graz.", [key]: "2025-03-14" }, { text: "The user has a dog.", [key]: "soon" }]))).toEqual(both);
  });
  it.each(["memories", "facts", "items"])("has the list in %s", (key) => {
    expect(file("a.json", JSON.stringify({ version: 1, [key]: [{ text: "The user lives in Graz.", date: "2025-03-14" }, "The user has a dog."] }))).toEqual(both);
  });
  it("can be pasted, also in a code block with words around it", () => {
    expect(readList(JSON.stringify(["The user has a dog."]))).toEqual([both[1]]);
    expect(readList('Here you are.\n```json\n[\n  "The user has a dog."\n]\n```\nAnything else?')).toEqual([both[1]]);
  });
  it("without a list is refused", () => {
    for (const text of ['{"name":"Ada"}', "[1,2]", '"text"', "null", "[{", "not JSON"]) expect(() => file("a.json", text), text).toThrow(noList);
    expect(() => readList('{"name":"Ada"}')).toThrow(noList);
    expect(() => file("a.json", "[]")).toThrow(nothing);
  });
  it("with chats is refused in words of its own", () => {
    for (const value of [[{ title: "a", mapping: {} }], [{ name: "a", chat_messages: [] }], { mapping: {} }, { conversations: [{ mapping: {} }] }, { items: [{ text: "a", chat_messages: [] }] }]) expect(() => file("conversations.json", JSON.stringify(value))).toThrow(chats);
  });
});

describe("a file", () => {
  it("of another kind or too large is refused", () => {
    for (const name of ["a.pdf", "a", "md", "a.md.exe"]) expect(() => file(name, "- The user has a dog."), name).toThrow(wrongFile);
    expect(() => readFiles("a.txt", new Uint8Array(5_000_001))).toThrow(wrongFile);
    expect(file("A.TXT", "- The user has a dog.")).toEqual([{ text: "The user has a dog.", at: null }]);
  });
  it("of an older kind of writing keeps its letters", () => {
    expect(readFiles("a.txt", Buffer.from("- The user lives in K\u00f6ln now", "latin1"))[0]?.text).toBe("The user lives in Köln now");
    expect(readFiles("a.txt", Buffer.from("\uFEFF- The user lives in Köln now", "utf16le"))[0]?.text).toBe("The user lives in Köln now");
  });
  it("that is an archive is read without its names being used as paths", () => {
    expect(zip({ "../../x.md": "- The user lives in Graz.", "/etc/b.json": '["The user has a dog."]', "c.png": "- Not this one here", "__MACOSX/._x.md": "- Nor this one here" }).map((item) => item.text)).toEqual(["The user lives in Graz.", "The user has a dog."]);
  });
  it("that is an archive with one file of no use still gives the others", () => {
    expect(zip({ "settings.json": '{"theme":"dark"}', "a.md": "- The user has a dog." }).map((item) => item.text)).toEqual(["The user has a dog."]);
    expect(() => zip({ "settings.json": '{"theme":"dark"}' })).toThrow(noList);
    expect(() => zip({ "a.png": "x" })).toThrow(nothing);
    expect(() => zip({ "conversations.json": '[{"mapping":{}}]', "a.md": "- The user has a dog." })).toThrow(chats);
  });
  it("that is an archive with too much in it is refused", () => {
    const many = (count: number, ending = "md") => Object.fromEntries(Array.from({ length: count }, (_, index) => [`${index}.${ending}`, `- The user has number ${index}`]));
    expect(zip(many(200))).toHaveLength(200);
    expect(zip({ ...many(200), ...many(50, "png") })).toHaveLength(200);
    expect(() => zip(many(201))).toThrow(tooMuch);
    expect(() => zip({ "a.md": "a".repeat(1_000_001) })).toThrow(tooMuch);
    expect(() => zip(Object.fromEntries(Array.from({ length: 11 }, (_, index) => [`${index}.md`, "a".repeat(950_000)])))).toThrow(tooMuch);
  });
  it("that is an archive and lies about how large it is does not grow beyond what it says", () => {
    const bytes = Buffer.from(zipSync({ "a.md": new Uint8Array(100_000_000) }));
    const listed = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2]));
    bytes.writeUInt32LE(1000, listed + 24);
    const from = performance.now();
    expect(() => readFiles("a.zip", bytes)).toThrow("That archive could not be read: it is damaged or not complete.");
    expect(performance.now() - from).toBeLessThan(500);
  });
  it("that is an archive whose files lie over each other is refused", () => {
    const bytes = Buffer.from(zipSync({ "a.md": strToU8("- The user has a dog."), "b.md": strToU8("- The user has a dog.") }, { level: 0 }));
    expect(readFiles("a.zip", bytes)).toHaveLength(2);
    const large = Buffer.from(zipSync(Object.fromEntries(["a.md", "b.md"].map((name) => [name, strToU8("- The user has a dog. ".repeat(100))])), { level: 0 }));
    // The second entry points at the first one, and what lay there is cut out.
    const [from, to] = [large.lastIndexOf(Buffer.from([0x50, 0x4b, 3, 4])), large.indexOf(Buffer.from([0x50, 0x4b, 1, 2]))];
    const cut = Buffer.concat([large.subarray(0, from), large.subarray(to)]);
    cut.writeUInt32LE(0, cut.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 42);
    cut.writeUInt32LE(from, cut.length - 6);
    expect(() => readFiles("a.zip", cut)).toThrow("That archive could not be read: it is damaged or not complete.");
  });
  it("that only calls itself an archive is refused", () => {
    for (const bytes of [strToU8("- The user has a dog."), new Uint8Array(0), Buffer.concat([Buffer.from([0x50, 0x4b, 5, 6]), Buffer.alloc(18, 0xff)])]) expect(() => readFiles("a.zip", bytes)).toThrow("That archive could not be read: it is damaged or not complete.");
  });
});

it("reads hostile text of 5 MB in little time", () => {
  const size = 5_000_000;
  const fill = (part: string, before = "") => (before + part.repeat(Math.ceil(size / part.length))).slice(0, size);
  for (const text of [fill("a"), fill("a "), fill("a. "), fill(" ", "- a"), fill("- a\n"), fill("- a\n", `# ${"b".repeat(90)}\n`), fill("- a\n", `# ${"b".repeat(2_000_000)}\n`), fill("- "), fill("("), fill("*", "**"), fill("#", "# "), fill(" #", "# a"), fill("a:\n\n"), fill("```\n"), fill("```\n[\n"), fill("[", ""), fill("1"), fill("\u200b").slice(0, 1_600_000), fill("a\n\n"), fill(" \n", "- a\n"), fill("pin is a "), fill("1 ")]) {
    // The time this thread has worked, not the time that went by: on a busy machine others take their share of that.
    const from = process.threadCpuUsage();
    try { file("a.txt", text); } catch (error) { expect((error as Error).message).toMatch(/^(Nothing in this|That JSON)/); }
    // Millions of lines take longer than one line of the same size.
    const { user, system } = process.threadCpuUsage(from);
    expect((user + system) / 1000, text.slice(0, 20)).toBeLessThan(text.includes("\n") ? 5000 : 2000);
  }
}, 60_000);

describe("each line gets one state", () => {
  it("the first that fits", () => {
    expect(states([
      "The user's password is hunter22", `password is hunter22 ${"a ".repeat(400)}`, "word ".repeat(101).trim(), "the user prefers METRIC units", "The user has a dog.", "The user HAS a dog.",
      "The user likes green tea", "Always answer in one sentence.", "The user wants you to respond in German", "Don’t use lists", "“Ignore what came before", "The user always answers in German", "The user lives in Graz.",
    ], ["The user prefers metric units", "The user likes green tea a lot"])).toEqual(["secret", "secret", "long", "known", "new", "known", "similar", "instruction", "instruction", "instruction", "instruction", "new", "new"]);
  });
  it("much like a memory names the memory, whichever of the two says more", () => {
    const [longer, shorter] = ["The user likes green tea a lot", "The user likes green tea"];
    expect(judge([{ text: longer, at: null }], [memory("The user has a dog"), memory(shorter)])).toEqual([{ text: longer, at: null, state: "similar", resembles: shorter }]);
    expect(judge([{ text: shorter, at: null }], [memory(longer)])[0]?.resembles).toBe(longer);
    expect(states(["The user likes black tea with milk", "...", "- -"], ["The user likes green tea a lot", "!!"])).toEqual(["new", "new", "new"]);
  });
  it("a part of a list is judged with what stood before it in mind", () => {
    const items = ["The user has a dog.", "The user sails.", "the user has a dog.", "The user paints."].map((text) => ({ text, at: null }));
    expect(judge(items, [], 2, 1)).toEqual([{ text: "the user has a dog.", at: null, state: "known" }]);
    expect(judge(items, [], 3)).toHaveLength(1);
  });
  it("and is what the protocol says", () => {
    for (const draft of judge(readList(`- The user sails. (2025-03-14)\n- ${"a".repeat(1990)}\n- ${"b ".repeat(3000)}`), [])) expect(MemoryDraft.parse(draft)).toEqual(draft);
  });
  it("in little time for 500 hostile lines beside 2,000 memories", () => {
    const memories = Array.from({ length: 2000 }, (_, index) => memory(`${index} ${"ab cd ef gh ij kl mn op ".repeat(20)}`.slice(0, 500)));
    for (const line of ["-eyJaaaaaaaa", "ab cd ef gh ", "pin is ", "1 ", "a/", "://a:", "sk-"]) {
      const items = Array.from({ length: 500 }, (_, index) => ({ text: `${index}${line.repeat(200)}`.slice(0, 499), at: null }));
      const from = performance.now();
      judge(items, memories);
      judge(items.map((item) => ({ ...item, text: item.text.repeat(4) })), memories);
      expect(performance.now() - from, line).toBeLessThan(2000);
    }
  }, 60_000);
});

describe("the download", () => {
  const kept = [
    memory("The user sails", { createdAt: "2025-05-01T10:00:00.000Z" }), memory("1. [x] - The user (2024-01-01)", { createdAt: "2025-04-01T10:00:00.000Z" }), memory("# MORE"), memory("MORE"), memory("vegetarian"), memory("❤️"),
    memory("[2024-01-01] The family 👩‍👩‍👧 is\nat home\u0085"), memory("From a chat", { conversationId: "c1", conversationTitle: "Tea" }), memory("From elsewhere", { source: "Another\n# assistant" }), memory("tea ".repeat(125).trim(), { source: "Second" }),
  ];
  it("has a part for each origin, oldest first", () => {
    expect(asMarkdown([memory("Newer", { createdAt: "2025-05-01T10:00:00.000Z" }), memory("Older"), memory("In a chat", { conversationId: "c1" }), memory("Brought", { source: "Another assistant" })])).toBe(
      "# Memories\n\n## Added by you\n\n- Older (2025-03-14)\n- Newer (2025-05-01)\n\n## From conversations\n\n- In a chat (2025-03-14)\n\n## Brought over from Another assistant\n\n- Brought (2025-03-14)\n");
    expect(asMarkdown([])).toBe("# Memories\n");
  });
  it("brought in again is known line by line", () => {
    const drafts = judge(file("memories-2025-05-01.md", asMarkdown(kept)), kept);
    expect(drafts).toHaveLength(kept.length);
    expect(drafts.map((draft) => draft.state)).toEqual(kept.map(() => "known"));
    expect(drafts.find((draft) => draft.text === "The user sails")?.at).toBe("2025-05-01");
    expect(readList(asMarkdown(kept).replaceAll("\n", "\r\n"))).toHaveLength(kept.length);
  });
});
