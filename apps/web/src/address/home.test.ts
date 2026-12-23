import { expect, it } from "vitest";
import { homeAt } from "./home.ts";

it("finds the private address a page was opened at", () => {
  for (const host of ["192.168.1.20", "10.0.0.5", "172.16.0.1", "172.31.255.1", "100.64.0.1", "100.127.0.1"]) expect(homeAt(`http://${host}:8080`)).toBe(host);
  expect(homeAt("http://[fd00::5]:8080")).toBe("fd00::5");
});
it("takes no name, no public address and not the machine itself for one", () => {
  for (const host of ["localhost", "127.0.0.1", "8.8.8.8", "172.32.0.1", "100.128.0.1", "10.example.com", "nas.lan", "[::1]", "[fe80::1]", "[2001:db8::1]"]) expect(homeAt(`http://${host}:8080`), host).toBeNull();
});
