import { type DavServer, startDavServer } from "./dav-server.ts";

export type Nextcloud = DavServer & { /** Whether the person said yes on its page. */ agrees: boolean; /** How often it gave the password. */ polls: number; /** The address it gives with the password, and the one of its page. */ named: string; page: string };

/** A file server with the page of a Nextcloud where a person lets an app in. */
export async function startNextcloud(password: string): Promise<Nextcloud> {
  const dav = await startDavServer({ password }), origin = `http://127.0.0.1:${dav.port}`;
  const state = Object.assign(dav, { agrees: false, polls: 0, named: origin, page: origin });
  dav.collections = [{ href: "/home/ada/work/", name: "Work", kind: "calendar" }, { href: "/home/ada/people/", name: "People", kind: "addressbook" }];
  dav.answer = ({ url }, response) => {
    const json = (value: object) => { response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value)); return true; };
    if (url === "/index.php/login/v2") return json({ poll: { token: "token-wren", endpoint: `${origin}/index.php/login/v2/poll` }, login: `${state.page}/index.php/login/v2/flow/abc` });
    if (url !== "/index.php/login/v2/poll") return false;
    if (!state.agrees || dav.asked.at(-1)?.body !== "token=token-wren") { response.writeHead(404).end("[]"); return true; }
    state.polls++;
    return json({ server: state.named, loginName: "ada", appPassword: password });
  };
  return state;
}
