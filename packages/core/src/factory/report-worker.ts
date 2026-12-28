import { XMLParser } from "fast-xml-parser";
import { firstOf, readable } from "../online/characters.ts";
import type { TestReport } from "./report.ts";
import type { TestCount } from "./store.ts";

const longestText = 4000;

type Node = Record<string, unknown>;
const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined ? [] : [value]);
const nodes = (value: unknown): Node[] => listOf(value).filter(isNode);

const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** Only the five names that XML itself knows. A document cannot bring names of its own. */
const decoded = (text: string): string => text.replace(/&(amp|lt|gt|quot|apos);/g, (whole, name: string) => named[name] ?? whole);
const attribute = (node: Node, name: string): string => { const value = node[`@${name}`]; return typeof value === "string" ? readable(decoded(value)) : ""; };
const textOf = (value: unknown): string => (typeof value === "string" ? decoded(value) : isNode(value) ? textOf(value["#text"]) + listOf(value["#cdata"]).join("") : "");

/** The model's commands see the workspace here, and so do the tests. */
const fromWorkspace = (path: string): string => path.replace(/^\/workspace\//, "");
const isPath = (text: string): boolean => text.includes("/") || /\.[cm]?[jt]sx?$/.test(text);
/** Parts of a key are joined by line ends, so none may hold one. */
const oneLine = (text: string): string => text.replace(/\s/g, " ");
/** What Node writes for a test that did not run itself: a hook of its own failed, or one of its group did. */
const notItself = new Set(["hookFailed", "cancelledByParent"]);

function casesIn(suite: Node): Node[] { return [...nodes(suite.testcase), ...nodes(suite.testsuite).flatMap(casesIn)]; }

/** What failed, with the message first. Some runners repeat it in the text. */
function whyOf(problems: unknown[]): string {
  const texts = problems.map((problem) => {
    const message = isNode(problem) ? attribute(problem, "message") : "", text = readable(textOf(problem)).trim();
    return text.includes(message) ? text : `${message}\n${text}`.trim();
  });
  return texts.filter(Boolean).join("\n\n");
}

/** Reads a JUnit report. Throws for anything else. */
export function countTests(xml: string): TestReport {
  // Checked first, because the parser alone also takes a report that was cut off.
  const root = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@", cdataPropName: "#cdata", processEntities: false, parseTagValue: false, parseAttributeValue: false }).parse(xml, true) as Node;
  if (!("testsuites" in root || "testsuite" in root)) throw new Error("Not a test report.");
  const tests = new Map<string, TestCount>(), outside: string[] = [], failures: TestReport["failures"] = [];
  for (const test of [...nodes(root.testsuites), root].flatMap(casesIn)) {
    const className = fromWorkspace(oneLine(attribute(test, "classname"))), name = oneLine(attribute(test, "name"));
    const file = fromWorkspace(oneLine(attribute(test, "file"))) || (isPath(className) ? className : "");
    const errors = listOf(test.error), failed = listOf(test.failure), isSkipped = "skipped" in test;
    // A file that cannot load stands there as a failed test with the name of the file.
    const isFile = file !== "" && `/${file}`.endsWith(`/${fromWorkspace(name)}`);
    if (errors.length || (failed.length && !isSkipped && (isFile || nodes(failed).some((failure) => notItself.has(attribute(failure, "type")))))) {
      const where = [...new Set([file, name])].filter(Boolean).join(" > ");
      outside.push(firstOf(`${where}\n${whyOf([...errors, ...failed])}`.trim(), longestText));
      continue;
    }
    const key = [file, className, name].join("\n"), count = tests.get(key) ?? { key, passed: 0, failed: 0, skipped: 0 };
    tests.set(key, count);
    if (isSkipped) count.skipped++;
    else if (failed.length) { count.failed++; failures.push({ key, text: firstOf(whyOf(failed), longestText) }); }
    else count.passed++;
  }
  return { tests: [...tests.values()], outside, failures };
}

// The tests import what is above, in a process that gets messages of its own. What cannot be read ends this one without an answer.
if (import.meta.main) process.on("message", (message) => { process.send?.(countTests(new TextDecoder().decode(message as Uint8Array))); });
