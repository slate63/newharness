import { connect as dial, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { type AccountDefinition, AccountServers, accountTools, type AccountTalk } from "../../../packages/core/src/personal/account-server.ts";
import { writeLines } from "../../../packages/core/src/personal/content-lines.ts";
import { inThread } from "../../../packages/core/src/personal/in-thread.ts";
import { readContacts } from "../../../packages/core/src/personal/read-contacts.ts";
import { keepObjects } from "../../fixtures/dav-objects.ts";
import { startDavServer } from "../../fixtures/dav-server.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });

const card = (...lines: string[]) => writeLines(["BEGIN:VCARD", "VERSION:3.0", ...lines, "END:VCARD"]);
const read = (text: string, search: string) => readContacts(text, { search });
const first = (text: string, search: string) => read(text, search).contacts[0];

/** An account of its own, without the rest of the server. */
async function own({ books = ["people"] } = {}) {
  const server = await startDavServer();
  cleanup.push(server.close);
  for (const name of books) server.collections.push({ href: `/home/ada/${name}/`, name, kind: "addressbook" });
  const objects = keepObjects(server);
  const definition: AccountDefinition = {
    transport: { type: "account", provider: "test", user: "ada", mail: null, calendar: null, contacts: { url: `http://127.0.0.1:${server.port}/` }, files: null, certificate: null },
    password: "secret", hosts: [`127.0.0.1:${server.port}`],
  };
  const servers = new AccountServers({
    account: () => definition, timeZone: () => "Europe/Berlin", log: () => {}, tools: accountTools,
    dial: () => ({ port }) => new Promise<Socket>((resolve, reject) => { const socket = dial(port, "127.0.0.1", () => resolve(socket)); socket.once("error", reject); }),
  });
  cleanup.push(() => servers.closeAll());
  const find = async (text: string) => {
    const tool = accountTools.find(({ name }) => name === "find_contact")!;
    const talk = { userId: "ada", ask: async () => { throw new Error("Nobody was to be asked."); }, signal: new AbortController().signal } as unknown as AccountTalk;
    const { content } = await tool.run(tool.parameters.parse({ text }) as never, servers.openFor("ada", "x"), talk);
    return (content[0] as { text: string }).text;
  };
  return { server, objects, find };
}

describe("reading contacts", () => {
  it("finds a folded name with an umlaut by its plain letters", () => {
    const text = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Jürgen Mü\r\n ller\r\nEND:VCARD\r\n";
    for (const search of ["Jurgen Muller", "Juergen Mueller", "Müller, Jürgen", "MÜLLER", "Mu\u0308ller"]) expect(first(text, search)?.name, search).toBe("Jürgen Müller");
    expect(first(card("FN:Anna Mueller"), "Müller")?.name).toBe("Anna Mueller");
    expect(first(card("FN:Łukasz Weiß"), "lukasz weiss")?.name).toBe("Łukasz Weiß");
    expect(read(text, "Jurgen Meier").contacts).toEqual([]);
  });
  it("reads both versions", () => {
    expect(first(card(
      "N:Lovelace;Ada;;;", "FN:Ada Lovelace", "ORG:Engines\\, Ltd.;Research", "item1.EMAIL;type=INTERNET;type=WORK;type=pref:ada@example.com", "item1.X-ABLabel:Office",
      "EMAIL;TYPE=HOME:ada@example.org", "TEL;TYPE=CELL,VOICE:+44 20 1", "BDAY;VALUE=date:1985-12-10", "PHOTO;ENCODING=b;TYPE=JPEG:AAAA====",
    ), "ada")).toEqual({ name: "Ada Lovelace", company: "Engines, Ltd., Research", mails: ["ada@example.com (work)", "ada@example.org (home)"], phones: ["+44 20 1 (cell)"], birthday: "1985-12-10" });
    expect(first(writeLines([
      "BEGIN:VCARD", "VERSION:4.0", "FN;LANGUAGE=en:Ada Lovelace", "ORG:Engines", 'EMAIL;TYPE="work,home";PREF=1:ada@example.com', 'TEL;VALUE=uri;PREF=1;TYPE="voice,home":tel:+44-20-1;ext=102', "BDAY:19851210", "END:VCARD",
    ]), "ada")).toEqual({ name: "Ada Lovelace", company: "Engines", mails: ["ada@example.com (work, home)"], phones: ["+44-20-1 ext. 102 (home)"], birthday: "1985-12-10" });
  });
  it("reads quoted-printable, also over several lines and in another character set", () => {
    const text = [
      "BEGIN:VCARD", "VERSION:2.1", "N;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:M=C3=BCller;J=C3=BCrgen", "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:J=C3=BCrgen=", " M=C3=BCl=", "ler", "ORG;QUOTED-PRINTABLE;CHARSET=ISO-8859-1:Caf=E9 =3B Co;Bar",
      "PHOTO;ENCODING=BASE64:AAA=", "EMAIL:j@example.com", "END:VCARD",
    ].join("\r\n");
    expect(first(text, "jurgen muller")).toMatchObject({ name: "Jürgen Müller", company: "Café ; Co, Bar", mails: ["j@example.com"] });
    expect(first(card("FN;ENCODING=QUOTED-PRINTABLE;CHARSET=nonsense:=C3=84nne"), "anne")?.name).toBe("Änne");
  });
  it("shows the address of a card without a name", () => {
    expect(first(card("FN:", "N:;;;;", "EMAIL:grace@example.com"), "grace")?.name).toBe("grace@example.com");
    expect(first(card("N:Hopper;Grace;Brewster;;", "EMAIL:g@example.com"), "hopper")?.name).toBe("Grace Brewster Hopper");
    expect(first(card("FN:", "ORG:Navy", "EMAIL:g@example.com"), "navy")?.name).toBe("Navy");
  });
  it("finds by address, company and nickname, and by words from several of them", () => {
    const text = card("FN:Grace Hopper", "NICKNAME:Amazing", "ORG:Navy", "EMAIL:grace@example.com");
    for (const search of ["example.com", "navy", "amazing", "grace navy"]) expect(first(text, search)?.name, search).toBe("Grace Hopper");
    expect(read(text, "grace army").contacts).toEqual([]);
  });
  it("reads birthdays with and without a year", () => {
    const birthday = (line: string) => first(card("FN:A", line), "a")?.birthday;
    expect(birthday("BDAY:1985-04-12T00:00:00Z")).toBe("1985-04-12");
    expect(birthday("BDAY:--0412")).toBe("04-12 (month-day, no year)");
    expect(birthday("BDAY;X-APPLE-OMIT-YEAR=1604:1604-04-12")).toBe("04-12 (month-day, no year)");
    expect(birthday("BDAY;VALUE=text:circa 1800")).toBe("circa 1800");
  });
  it("leaves out groups, and counts what is no card", () => {
    const answer = (...data: string[]) => `<d:multistatus xmlns:d="DAV:" xmlns:a="urn:ietf:params:xml:ns:carddav">${data.map((each) => `<d:response><d:href>/x</d:href><d:propstat><d:prop><a:address-data>${each}</a:address-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`).join("")}</d:multistatus>`;
    expect(read(answer(card("FN:Family", "X-ADDRESSBOOKSERVER-KIND:group"), card("FN:Family", "KIND:group"), "nothing", card("FN:Family Doctor")), "family")).toMatchObject({ contacts: [{ name: "Family Doctor" }], more: false, unread: 1 });
  });
  it("happens in a process of its own, which gives up on what is no address book", async () => {
    expect((await inThread("contacts", card("FN:Ada"), { search: "ada" })).contacts).toHaveLength(1);
    await expect(inThread("contacts", "<html>Sign in</html>", { search: "ada" })).rejects.toThrow("What the server sent is no address book that can be read.");
  });
});

describe("finding a contact", () => {
  it("is a quiet tool that only looks", () => {
    expect(accountTools.find(({ name }) => name === "find_contact")).toMatchObject({ part: "contacts", looks: true, quiet: true, asksItself: false });
  });
  it("shows what is known of a person, each on a line that nothing else can pass for", async () => {
    const { objects, find, server } = await own();
    objects.put("/home/ada/people/1.vcf", card("FN:Ada\\n- Eve", "ORG:Engines", "EMAIL;TYPE=WORK:ada@example.com", "EMAIL:ada@example.org", "TEL:+44 20 1", "BDAY:1985-12-10"));
    objects.put("/home/ada/people/2.vcf", card("FN:Grace"));
    expect((await find("ada")).split("\n")).toEqual(["- Ada - Eve", "  company: Engines", "  mail: ada@example.com (work), ada@example.org", "  phone: +44 20 1", "  birthday: 1985-12-10"]);
    expect(await find("nobody")).toBe("No contact was found for that.");
    // Pictures are not asked for.
    expect(server.asked.findLast(({ method }) => method === "REPORT")?.body).not.toMatch(/PHOTO|<a:allprop/);
    expect(objects.writes()).toEqual([]);
    await expect(find(" , ")).rejects.toThrow("Say whom to look for.");
  });
  it("shows 20 of 21, and says that there are more", async () => {
    const { objects, find } = await own({ books: ["people", "work"] });
    for (let count = 1; count <= 20; count++) objects.put(`/home/ada/people/${count}.vcf`, card(`FN:Ada ${count}`));
    expect(await find("ada")).not.toContain("more than");
    objects.put("/home/ada/work/21.vcf", card("FN:Ada 21"));
    const list = await find("ada");
    expect(list.match(/^- /gm)).toHaveLength(20);
    expect(list.split("\n").at(-1)).toBe("There are more than 20 matches. Ask for more of the name.");
  });
  it("names the address book that failed and gives what the others hold", async () => {
    const { objects, find, server } = await own({ books: ["people", "work"] });
    objects.put("/home/ada/people/1.vcf", card("FN:Ada"));
    const { answer } = server;
    let broken = "/home/ada/work/";
    server.answer = (request, response) => { if (request.method === "REPORT" && request.url?.startsWith(broken)) { response.writeHead(500).end(); return true; } return answer(request, response); };
    expect((await find("ada")).split("\n")).toEqual(["- Ada", "  address book: people", "work could not be read. Contacts: the server answered 500."]);
    broken = "/home/ada/";
    await expect(find("ada")).rejects.toThrow("people could not be read.");
  });
  it("says when the account has no address book", async () => {
    await expect((await own({ books: [] })).find("ada")).rejects.toThrow("This account has no address book.");
  });
});
