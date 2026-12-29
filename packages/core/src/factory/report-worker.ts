import { XMLParser } from "fast-xml-parser";
import { firstOf, readable } from "../online/characters.ts";
import type { TestReport } from "./report.ts";
import type { TestCount } from "./store.ts";

const longestText = 4000;
/** So many failures of each kind are kept, because few are ever shown. How each test went is counted for all. */
const mostKept = 1000;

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
/** A group can have a slash in its name too, such as "GET /api works". */
const isPath = (text: string): boolean => /\.[cm]?[jt]sx?$/.test(text) || (text.includes("/") && /\.[a-z]\w*$/i.test(text.slice(text.lastIndexOf("/") + 1)));
/** Parts of a key are joined by line ends, so none may hold one. */
const oneLine = (text: string): string => text.replace(/\s/g, " ");
/** What Node writes for a test that did not run itself: a hook of its own failed, or one of its group did. */
const notItself = new Set(["hookFailed", "cancelledByParent"]);

function casesIn(suite: Node): Node[] { return [...nodes(suite.testcase), ...nodes(suite.testsuite).flatMap(casesIn)]; }

type Case = { test: Node; file: string; className: string; name: string };
function caseOf(test: Node): Case {
  const className = fromWorkspace(oneLine(attribute(test, "classname")));
  return { test, className, name: oneLine(attribute(test, "name")), file: fromWorkspace(oneLine(attribute(test, "file"))) || (isPath(className) ? className : "") };
}

/** The parts of all names, each below the one before it. */
type Names = Map<string, Names>;
const partsOf = ({ file, className, name }: Case): string[] => [file, className, ...name.split(" > ")];
/**
 * Says which cases are groups. When a hook of a group fails, Vitest writes the group itself as a failed test, after its tests, whose names begin with its
 * own. Each part of a name is looked at once, because a report can hold very many.
 */
function groupsIn(cases: Case[]): (one: Case) => boolean {
  const all: Names = new Map();
  for (const one of cases) {
    let at = all;
    for (const part of partsOf(one)) { const next: Names = at.get(part) ?? new Map(); at.set(part, next); at = next; }
  }
  return (one) => { let at: Names | undefined = all; for (const part of partsOf(one)) at = at?.get(part); return (at?.size ?? 0) > 0; };
}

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
  const cases = [...nodes(root.testsuites), root].flatMap(casesIn).map(caseOf), isGroup = groupsIn(cases);
  for (const one of cases) {
    const { test, file, className, name } = one;
    const errors = listOf(test.error), failed = listOf(test.failure), isSkipped = "skipped" in test;
    // A file that cannot load stands there as a failed test with the name of the file.
    const isFile = file !== "" && `/${file}`.endsWith(`/${fromWorkspace(name)}`);
    if (errors.length || (failed.length && !isSkipped && (isFile || isGroup(one) || nodes(failed).some((failure) => notItself.has(attribute(failure, "type")))))) {
      const where = [...new Set([file, name])].filter(Boolean).join(" > ");
      if (outside.length < mostKept) outside.push(firstOf(`${where}\n${whyOf([...errors, ...failed])}`.trim(), longestText));
      continue;
    }
    // Node writes a file that ran no test as one that passed.
    if (isFile && !failed.length && attribute(test, "file") !== "") continue;
    const key = [file, className, name].join("\n"), count = tests.get(key) ?? { key, passed: 0, failed: 0, skipped: 0 };
    tests.set(key, count);
    if (isSkipped) count.skipped++;
    else if (failed.length) { count.failed++; if (failures.length < mostKept) failures.push({ key, text: firstOf(whyOf(failed), longestText) }); }
    else count.passed++;
  }
  return { tests: [...tests.values()], outside, failures };
}

// The tests import what is above, in a process that gets messages of its own. What cannot be read ends this one without an answer.
if (import.meta.main) process.on("message", (message) => { process.send?.(countTests(new TextDecoder().decode(message as Uint8Array))); });
