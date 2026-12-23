import { expect, test } from "vitest";
import { deviceOf } from "./install.ts";

test("a phone or tablet is told from a computer", () => {
  const safari = "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0";
  expect(deviceOf(`Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) ${safari} Mobile/15E148 Safari/604.1`, 5)).toEqual({ system: "apple", kind: "phone" });
  expect(deviceOf(`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${safari} Safari/605.1.15`, 5)).toEqual({ system: "apple", kind: "ipad" });
  expect(deviceOf(`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${safari} Safari/605.1.15`, 0)).toBeNull();
  expect(deviceOf("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/161.0.0.0 Mobile Safari/537.36", 5)).toEqual({ system: "android", kind: "phone" });
  expect(deviceOf("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/161.0.0.0 Safari/537.36", 5)).toEqual({ system: "android", kind: "tablet" });
  expect(deviceOf("Mozilla/5.0 (Android 16; Mobile; rv:150.0) Gecko/150.0 Firefox/150.0", 5)).toEqual({ system: "android", kind: "phone" });
  expect(deviceOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/161.0.0.0 Safari/537.36", 10)).toBeNull();
});
