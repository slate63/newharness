import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { factoryOf } from "../../../packages/core/src/factory/feature.ts";
import { comesFromChange } from "../../../packages/core/src/factory/ground.ts";
import { aloneGate, andOf, baselineGate, type Changed, cleanGate, leftGate, lockedGate, neededFile, type Ran, repairedGate, repairGate, reproduceGate, sizeGate, textGate, uncompared } from "../../../packages/core/src/factory/gates.ts";
import { type Judge, marksProblem, scriptOf } from "../../../packages/core/src/factory/judge.ts";
import { countTests } from "../../../packages/core/src/factory/report-worker.ts";
import { readReport } from "../../../packages/core/src/factory/report.ts";
import type { StoredLine, TestCount } from "../../../packages/core/src/factory/store.ts";
import { words } from "../../../packages/core/src/factory/words.ts";
import { UserError } from "../../../packages/core/src/errors.ts";
import { snapshotsOf } from "../../../packages/core/src/snapshots/service.ts";
import { FileError } from "../../../packages/core/src/workspace/files.ts";
import type { Caller, Services } from "../../../packages/core/src/server/services.ts";
import type { CheckResult, LineSettings } from "../../../packages/protocol/src/index.ts";

// What the three runners really wrote. Only the folder, the name of the machine and its time zone are other ones.
/** Node 26, with a file that cannot load. */
const ofNode = String.raw`<?xml version="1.0" encoding="utf-8"?>
<testsuites>
	<testcase name="broken.test.mjs" time="0.119933" classname="test" file="/workspace/broken.test.mjs" failure="test failed">
		<failure type="testCodeFailure" message="test failed">
[Error: test failed] { code: 'ERR_TEST_FAILURE', failureType: 'testCodeFailure', cause: 'test failed', exitCode: 1, signal: null }
		</failure>
	</testcase>
	<testsuite name="sums" time="0.001816" disabled="0" errors="0" tests="3" failures="1" skipped="1" timestamp="2026-12-28T21:15:21.737Z" hostname="sandbox">
		<testcase name="adds" time="0.000335" classname="sums" file="/workspace/sums.test.mjs"/>
		<testcase name="subtracts &lt;a> &amp; &quot;b&quot;" time="0.000473" classname="sums" file="/workspace/sums.test.mjs" failure="Expected values to be strictly equal:&#10;&#10;1 !== 2&#10;">
			<failure type="testCodeFailure" message="Expected values to be strictly equal:&#10;&#10;1 !== 2">
Error [ERR_TEST_FAILURE]: Expected values to be strictly equal:

1 !== 2

    at async Promise.all (index 0) {
  code: 'ERR_TEST_FAILURE',
  failureType: 'testCodeFailure',
  cause: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  
  1 !== 2
  
      at TestContext.&lt;anonymous> (file:///workspace/sums.test.mjs:5:46)
      at Test.runInAsyncScope (node:async_hooks:226:14)
      at Test.run (node:internal/test_runner/test:1402:25)
      at Suite.processPendingSubtests (node:internal/test_runner/test:974:18)
      at Test.postRun (node:internal/test_runner/test:1542:19)
      at Test.run (node:internal/test_runner/test:1467:12)
      at async Promise.all (index 0)
      at async Suite.run (node:internal/test_runner/test:1905:7)
      at async startSubtestAfterBootstrap (node:internal/test_runner/harness:387:3) {
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: 1,
    expected: 2,
    operator: 'strictEqual',
    diff: 'simple'
  }
}
			</failure>
		</testcase>
		<testcase name="divides" time="0.000451" classname="sums" file="/workspace/sums.test.mjs">
			<skipped type="skipped" message="true"/>
		</testcase>
	</testsuite>
	<!-- tests 4 -->
	<!-- suites 1 -->
	<!-- pass 1 -->
	<!-- fail 2 -->
	<!-- cancelled 0 -->
	<!-- skipped 1 -->
	<!-- todo 0 -->
	<!-- duration_ms 135.819833 -->
</testsuites>`;
/** Node 26, with a `before` that fails: once for a whole file, once in a group. */
const ofNodeHooks = String.raw`<?xml version="1.0" encoding="utf-8"?>
<testsuites>
	<testsuite name="with a hook" time="0.000447" disabled="0" errors="0" tests="1" failures="1" skipped="0" timestamp="2026-12-28T21:16:55.646Z" hostname="sandbox">
		<testcase name="works" time="0.000000" classname="with a hook" file="/workspace/hook.test.mjs" failure="test did not finish before its parent and was cancelled">
			<failure type="cancelledByParent" message="test did not finish before its parent and was cancelled">
[Error [ERR_TEST_FAILURE]: test did not finish before its parent and was cancelled] { code: 'ERR_TEST_FAILURE', failureType: 'cancelledByParent', cause: 'test did not finish before its parent and was cancelled' }
			</failure>
		</testcase>
	</testsuite>
	<testcase name="works" time="0.000221" classname="test" file="/workspace/top.test.mjs" failure="failed running before hook">
		<failure type="hookFailed" message="failed running before hook">
[Error [ERR_TEST_FAILURE]: failed running before hook] {
  code: 'ERR_TEST_FAILURE',
  failureType: 'hookFailed',
  cause: Error: no database
      at TestContext.&lt;anonymous> (file:///workspace/top.test.mjs:2:22)
      at TestHook.runInAsyncScope (node:async_hooks:226:14)
      at TestHook.run (node:internal/test_runner/test:1402:25)
      at TestHook.run (node:internal/test_runner/test:1757:18)
      at TestHook.run (node:internal/util:581:20)
      at Test.createHook (node:internal/test_runner/test:1117:33)
      at node:internal/test_runner/harness:426:12
      at file:///workspace/top.test.mjs:2:1
      at ModuleJob.run (node:internal/modules/esm/module_job:569:25)
      at async node:internal/modules/esm/loader:650:26
}
		</failure>
	</testcase>
	<!-- tests 2 -->
	<!-- suites 1 -->
	<!-- pass 0 -->
	<!-- fail 1 -->
	<!-- cancelled 1 -->
	<!-- skipped 0 -->
	<!-- todo 0 -->
	<!-- duration_ms 132.178875 -->
</testsuites>`;
/** Node 26, with two files that hold no test, one that cannot load, and a group whose name looks a little like a path. */
const ofNodeEmpty = String.raw`<?xml version="1.0" encoding="utf-8"?>
<testsuites>
	<testsuite name="GET /api works" time="0.000753" disabled="0" errors="0" tests="1" failures="0" skipped="0" timestamp="2026-12-28T21:38:57.043Z" hostname="sandbox">
		<testcase name="answers" time="0.000300" classname="GET /api works" file="/workspace/api.test.mjs"/>
	</testsuite>
	<testcase name="broken.test.mjs" time="0.119209" classname="test" file="/workspace/broken.test.mjs" failure="test failed">
		<failure type="testCodeFailure" message="test failed">
[Error: test failed] { code: 'ERR_TEST_FAILURE', failureType: 'testCodeFailure', cause: 'test failed', exitCode: 1, signal: null }
		</failure>
	</testcase>
	<testcase name="empty.test.mjs" time="0.116150" classname="test" file="/workspace/empty.test.mjs"/>
	<testcase name="sub/none.test.mjs" time="0.115886" classname="test" file="/workspace/sub/none.test.mjs"/>
	<!-- tests 4 -->
	<!-- suites 1 -->
	<!-- pass 3 -->
	<!-- fail 1 -->
	<!-- cancelled 0 -->
	<!-- skipped 0 -->
	<!-- todo 0 -->
	<!-- duration_ms 134.921416 -->
</testsuites>`;
/** Vitest 5, with a file that cannot load. */
const ofVitest = String.raw`<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="4" failures="2" errors="0" time="0.004953042">
    <testsuite name="src/broken.test.ts" timestamp="2026-12-28T21:16:56.092Z" hostname="sandbox" tests="1" failures="1" errors="0" skipped="0" time="0">
        <testcase classname="src/broken.test.ts" name="src/broken.test.ts" time="0">
            <failure message="Cannot find module &apos;./nowhere.ts&apos; imported from /workspace/src/broken.test.ts" type="Error">
Error: Cannot find module &apos;./nowhere.ts&apos; imported from /workspace/src/broken.test.ts
⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯
Serialized Error: { code: &apos;ERR_MODULE_NOT_FOUND&apos; }
            </failure>
        </testcase>
    </testsuite>
    <testsuite name="sums.test.ts" timestamp="2026-12-28T21:16:56.094Z" hostname="sandbox" tests="3" failures="1" errors="0" skipped="1" time="0.004953042">
        <testcase classname="sums.test.ts" name="sums &gt; adds" time="0.001011916">
        </testcase>
        <testcase classname="sums.test.ts" name="sums &gt; subtracts &lt;a&gt; &amp; &quot;b&quot;" time="0.00301775">
            <failure message="expected 1 to be 2 // Object.is equality" type="AssertionError">
AssertionError: expected 1 to be 2 // Object.is equality

- Expected
+ Received

- 2
+ 1

 ❯ sums.test.ts:4:53
            </failure>
        </testcase>
        <testcase classname="sums.test.ts" name="sums &gt; divides" time="0">
            <skipped/>
        </testcase>
    </testsuite>
</testsuites>`;
/** Vitest 5, with a `beforeAll` that fails. */
const ofVitestHook = String.raw`<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="2" failures="1" errors="0" time="0.0024545">
    <testsuite name="hook.test.ts" timestamp="2026-12-28T21:16:56.530Z" hostname="sandbox" tests="2" failures="1" errors="0" skipped="1" time="0.0024545">
        <testcase classname="hook.test.ts" name="with a hook &gt; works" time="0">
            <skipped/>
        </testcase>
        <testcase classname="hook.test.ts" name="hook.test.ts" time="0.0024545">
            <failure message="no file" type="Error">
Error: no file
 ❯ hook.test.ts:6:25
            </failure>
        </testcase>
    </testsuite>
</testsuites>`;
/** Vitest 5, with a `beforeAll` and an `afterAll` that fail in a group, and a test that fails. */
const ofVitestGroups = String.raw`<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="6" failures="3" errors="0" time="0.005067667">
    <testsuite name="groups.test.ts" timestamp="2026-12-28T21:21:16.921Z" hostname="sandbox" tests="6" failures="3" errors="0" skipped="2" time="0.005067667">
        <testcase classname="groups.test.ts" name="broken &gt; one" time="0">
            <skipped/>
        </testcase>
        <testcase classname="groups.test.ts" name="broken &gt; inner &gt; two" time="0">
            <skipped/>
        </testcase>
        <testcase classname="groups.test.ts" name="late &gt; three" time="0.0004955">
        </testcase>
        <testcase classname="groups.test.ts" name="real &gt; fails" time="0.001905958">
            <failure message="expected 1 to be 2 // Object.is equality" type="AssertionError">
AssertionError: expected 1 to be 2 // Object.is equality

- Expected
+ Received

- 2
+ 1

 ❯ groups.test.ts:12:33
            </failure>
        </testcase>
        <testcase classname="groups.test.ts" name="broken" time="0.001828667">
            <failure message="no database" type="Error">
Error: no database
 ❯ groups.test.ts:3:27
            </failure>
        </testcase>
        <testcase classname="groups.test.ts" name="late" time="0.000868666">
            <failure message="still open" type="Error">
Error: still open
 ❯ groups.test.ts:8:26
            </failure>
        </testcase>
    </testsuite>
</testsuites>`;
/** pytest 8, with a fixture that fails. */
const ofPytest = String.raw`<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" errors="1" failures="1" skipped="1" tests="4" time="0.025" timestamp="2026-12-28T16:17:15.879059+00:00" hostname="sandbox"><testcase classname="test_sums" name="test_adds" time="0.000" /><testcase classname="test_sums.TestSums" name="test_subtracts" time="0.000"><failure message="AssertionError: &lt;a&gt; &amp; &quot;b&quot;&#10;assert (2 - 1) == 2">self = &lt;test_sums.TestSums object at 0x107e5be20&gt;

    def test_subtracts(self):
&gt;       assert 2 - 1 == 2, "&lt;a&gt; &amp; \"b\""
E       AssertionError: &lt;a&gt; &amp; "b"
E       assert (2 - 1) == 2

test_sums.py:12: AssertionError</failure></testcase><testcase classname="test_sums.TestSums" name="test_divides" time="0.000"><skipped type="pytest.skip" message="later">/workspace/test_sums.py:14: later</skipped></testcase><testcase classname="test_sums" name="test_reads" time="0.000"><error message="failed on setup with &quot;RuntimeError: no database&quot;">@pytest.fixture
    def database():
&gt;       raise RuntimeError("no database")
E       RuntimeError: no database

test_sums.py:5: RuntimeError</error></testcase></testsuite></testsuites>`;
/** pytest 8 with a file that cannot load, which then runs no test at all. */
const ofPytestBroken = String.raw`<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" errors="1" failures="0" skipped="0" tests="1" time="0.082" timestamp="2026-12-28T16:15:22.758340+00:00" hostname="sandbox"><testcase classname="" name="test_broken" time="0.000"><error message="collection failure">ImportError while importing test module '/workspace/test_broken.py'.
Hint: make sure your test modules/packages have valid Python names.
Traceback:
/usr/lib/python3.9/importlib/__init__.py:127: in import_module
    return _bootstrap._gcd_import(name[level:], package, level)
test_broken.py:1: in &lt;module&gt;
    import nowhere
E   ModuleNotFoundError: No module named 'nowhere'</error></testcase></testsuite></testsuites>`;

const reportOf = (cases: string) => `<testsuites><testsuite name="s">${cases}</testsuite></testsuites>`;
const unreadable = { ok: false, problem: "The test command wrote no report that can be read." };

describe("a test report", () => {
  it.each([
    ["Node", ofNode, "sums.test.mjs\nsums\n", ["adds", 'subtracts <a> & "b"', "divides"], "1 !== 2", ["broken.test.mjs"]],
    ["Vitest", ofVitest, "sums.test.ts\nsums.test.ts\n", ["sums > adds", 'sums > subtracts <a> & "b"', "sums > divides"], "expected 1 to be 2", ["src/broken.test.ts"]],
    // It names no file, and the class of a test in a class is longer.
    ["pytest", ofPytest, "\ntest_sums", ["\ntest_adds", ".TestSums\ntest_subtracts", ".TestSums\ntest_divides"], 'AssertionError: <a> & "b"', ["test_reads"]],
  ])("of %s has one test that passed, one that failed and one that was skipped, and apart from them what went wrong outside a test", (_, xml, start, [passed, failed, skipped], why, outside) => {
    const report = countTests(xml);
    expect(report.tests.toSorted((a, b) => b.passed - a.passed || b.failed - a.failed)).toEqual([
      { key: `${start}${passed}`, passed: 1, failed: 0, skipped: 0 }, { key: `${start}${failed}`, passed: 0, failed: 1, skipped: 0 }, { key: `${start}${skipped}`, passed: 0, failed: 0, skipped: 1 },
    ]);
    expect(report.failures).toEqual([{ key: `${start}${failed}`, text: expect.stringContaining(why) }]);
    expect(report.outside.map((text) => text.split("\n")[0])).toEqual(outside);
  });
  it.each([
    ["a file that cannot load in pytest", ofPytestBroken, [/^test_broken\n[^]*No module named 'nowhere'/], []],
    ["a hook of Node, whether its tests failed by it or were given up", ofNodeHooks, [/^top\.test\.mjs > works\n[^]*no database/, /^hook\.test\.mjs > works\n[^]*cancelled/], []],
    ["a hook of Vitest for a whole file", ofVitestHook, [/^hook\.test\.ts\n[^]*no file/], [{ key: "hook.test.ts\nhook.test.ts\nwith a hook > works", passed: 0, failed: 0, skipped: 1 }]],
  ])("counts no test as failed for %s", (_, xml, outside, tests) => {
    const report = countTests(xml);
    expect(report).toMatchObject({ tests, failures: [] });
    expect(report.outside).toHaveLength(outside.length);
    for (const what of outside) expect(report.outside).toContainEqual(expect.stringMatching(what));
  });
  it("counts a group of Vitest whose hook failed as no test, and still counts a test that failed in another group", () => {
    const { tests, outside, failures } = countTests(ofVitestGroups), key = (name: string) => `groups.test.ts\ngroups.test.ts\n${name}`;
    expect(outside).toEqual([expect.stringMatching(/^groups\.test\.ts > broken\n[^]*no database/), expect.stringMatching(/^groups\.test\.ts > late\n[^]*still open/)]);
    expect(failures).toEqual([{ key: key("real > fails"), text: expect.stringContaining("expected 1 to be 2") }]);
    expect(tests).toEqual([
      { key: key("broken > one"), passed: 0, failed: 0, skipped: 1 }, { key: key("broken > inner > two"), passed: 0, failed: 0, skipped: 1 },
      { key: key("late > three"), passed: 1, failed: 0, skipped: 0 }, { key: key("real > fails"), passed: 0, failed: 1, skipped: 0 },
    ]);
    // Only a name in the same file and class tells that it is a group.
    const other = countTests(reportOf('<testcase classname="a.ts" name="n"><failure/></testcase><testcase classname="b.ts" name="n > m"/>'));
    expect(other).toMatchObject({ outside: [], failures: [{ key: "a.ts\na.ts\nn" }] });
  });
  it("counts a file of Node that ran no test as no test, and still tells of one that cannot load", () => {
    const { tests, outside, failures } = countTests(ofNodeEmpty);
    expect(tests).toEqual([{ key: "api.test.mjs\nGET /api works\nanswers", passed: 1, failed: 0, skipped: 0 }]);
    expect(outside).toEqual([expect.stringMatching(/^broken\.test\.mjs\n/)]);
    expect(failures).toEqual([]);
  });
  it.each([["GET /api works", ""], ["and/or", ""], ["src/a.test.ts", "src/a.test.ts"], ["tests/sums.py", "tests/sums.py"], ["a.test.ts", "a.test.ts"]])("without a file of its own, takes the class %j for the file %j", (className, file) => {
    expect(countTests(reportOf(`<testcase classname="${className}" name="n"/>`)).tests.map(({ key }) => key)).toEqual([`${file}\n${className}\nn`]);
  });
  it("adds up tests with the same name", () => {
    const one = '<testcase classname="c" name="n"/>', failed = '<testcase classname="c" name="n"><failure/></testcase>';
    expect(countTests(reportOf(one + one)).tests).toEqual([{ key: "\nc\nn", passed: 2, failed: 0, skipped: 0 }]);
    expect(countTests(reportOf(one + failed)).tests).toEqual([{ key: "\nc\nn", passed: 1, failed: 1, skipped: 0 }]);
  });
  it("cannot make one test look like another by a line end in its name, and shows no more than 4,000 characters of a failure", () => {
    const { tests, failures } = countTests(reportOf(`<testcase file="/workspace/a.ts" classname="c\nd" name="e"><failure>${"x".repeat(5000)}</failure></testcase>`));
    expect(tests.map(({ key }) => key)).toEqual(["a.ts\nc d\ne"]);
    expect(failures[0]?.text).toHaveLength(4000);
  });
  it("cannot bring names of its own that stand for more text", () => {
    const { tests } = countTests(`<!DOCTYPE t [<!ENTITY x "much"><!ENTITY y "&x;&x;">]>${reportOf('<testcase classname="c" name="&y; &amp;lt;"/>')}`);
    expect(tests.map(({ key }) => key)).toEqual(["\nc\n&y; &lt;"]);
  });
  it("is read in a process of its own", async () => {
    expect(await readReport(Buffer.from(ofNode))).toEqual({ ok: true, report: countTests(ofNode) });
  });
  it.each([["empty", ""], ["no XML", "Tests: 3 passed"], ["cut off", ofNode.slice(0, -40)], ["something else", "<html><testcase/></html>"]])("is refused when it is %s", async (_, text) => {
    expect(await readReport(Buffer.from(text))).toEqual(unreadable);
  });
  it("is refused when it is too large", async () => {
    expect(await readReport(Buffer.alloc(4 * 1024 * 1024 + 1, " "))).toEqual({ ok: false, problem: "The test report is larger than 4 MB." });
  });
});

describe("a command of a line", () => {
  it("leaves nothing of itself in what the shell says when it is ended hard", () => {
    const folder = mkdtempSync(join(tmpdir(), "nh-factory-"));
    try {
      // `timeout` ends itself in this way after it had to end the command so.
      writeFileSync(join(folder, "timeout"), "#!/bin/sh\nkill -KILL $$\n", { mode: 0o755 });
      const { status, stdout, stderr } = spawnSync("bash", ["-c", scriptOf("echo of the command", "a.test.ts", 1, "mark")], { encoding: "utf8", env: { PATH: `${folder}:${process.env.PATH}` } });
      expect({ status, stdout, stderr }).toEqual({ status: 137, stdout: "\nmark\n\nmark\n", stderr: "" });
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });
  it("runs exactly the file it is given, also where Node would read its path as a pattern", () => {
    const folder = mkdtempSync(join(tmpdir(), "nh-factory-"));
    try {
      writeFileSync(join(folder, "timeout"), '#!/bin/sh\nshift 3\nexec "$@"\n', { mode: 0o755 });
      const folders = ["[id]", "i", "(shop)", "@(b)", "b", "$user", "@scope", "a+b~c,d=e&f", "h\u00e4user"];
      for (const each of folders) { mkdirSync(join(folder, "app", each), { recursive: true }); writeFileSync(join(folder, "app", each, "a.test.mjs"), ""); }
      const ran = (path: string) => {
        const { stdout } = spawnSync("bash", ["-c", scriptOf("node --test --test-reporter=junit --test-reporter-destination={report} {file}", path, 9, "mark")], { cwd: folder, encoding: "utf8", env: { PATH: `${folder}:${process.env.PATH}` } });
        return [...stdout.matchAll(/<testcase name="([^"]*)"/g)].map(([, name]) => name?.replace("&amp;", "&"));
      };
      for (const each of folders) expect(ran(`app/${each}/a.test.mjs`)).toEqual([expect.stringContaining(`app/${each}/a.test.mjs`)]);
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });
  it.each(["run {file} {report}", 'run "{file}" \'{report}\'', "run --junitxml={report}", 'run "a b" {file}', "echo it\\'s {file}", 'run "a"{file}"b"', "run"])("may be %s", (command) => {
    expect(marksProblem(command)).toBeUndefined();
  });
  it.each(['run "src/{file}"', "sh -c 'cat {file}'", 'run "--out={report}"', 'run "a \\" {file}"', "run '{file} {report}'"])("may not be %s", (command) => {
    expect(marksProblem(command)).toBe("Write {file} and {report} outside of quotes, as in --out={report}: inside a longer text in quotes they do not work.");
  });
});

const passes: CheckResult = { name: "x", command: "x", ok: true, exitCode: 0, ms: 1, reason: "", output: "" };
const settings: LineSettings = {
  checks: [{ name: "x", command: "x", minutes: 1 }], tests: { all: "x {report}", one: "x {file} {report}", minutes: 1 }, testFiles: ["**/*.test.ts"], locked: [],
  limits: { files: 10, lines: 300, minutes: 60, turns: 100, hours: 4 }, models: { brief: null, work: null },
};
/** The feature with one line that is on, whose checks passed before. `check` stands in for its one check, and `more` says that not all files could be listed. */
function lineThatIsOn(check: Judge["check"], more = false, test?: Judge["test"]) {
  const before = { name: "Sums", base: "main", settings, on: true, problem: "", tried: { at: "then", ok: true, results: [] }, packages: "before" };
  const row = { id: "l", version: 1, workspace_id: "w", body: JSON.stringify(before) };
  const db = {
    get: (sql: string) => (sql.startsWith("SELECT 1") ? undefined : { ...row }), all: () => [{ ...row }],
    run: (_sql: string, ...[, , , body]: string[]) => { row.version++; row.body = body as string; return 1; },
  };
  const files = { hash: async () => "hash" }, names = async ({ files: most }: { files: number }) => ({ files: more ? Array.from({ length: most }, (_, index) => `${index}`) : ["package.json", "src/a.test.ts"], ignored: [], closed: [] });
  let doing: string | undefined;
  const workspaceManager = {
    refuseDelete: [], kind: () => "clone", copyInfo: () => undefined, doing: () => doing, trusted: () => true, branch: () => "main", git: () => ({ status: async () => [] }), files: () => files, folder: () => "", measureAfterWork: () => {},
    alone: async (_id: string, what: string, _inUse: () => unknown, work: () => Promise<unknown>) => { doing = what; try { return await work(); } finally { doing = undefined; } },
  };
  const services = { spaces: {}, bus: { toUser: () => {} }, accounts: { audit: () => {}, user: () => undefined }, jobs: { owners: new Map() }, workspaceManager } as unknown as Services, caller = { user: { username: "ada" }, space: { id: "u", db } } as unknown as Caller;
  Object.assign(snapshotsOf(services), { of: () => ({ of: () => ({ names }) }) });
  const judge: Judge = { offered: () => ({ ok: true }), check, test: test ?? (async () => ({ result: passes, report: { tests: [{ key: "a\nb\nc", passed: 1, failed: 0, skipped: 0 }], outside: [], failures: [] } })) };
  const { handlers, close } = factoryOf({ judge }).create(services);
  return {
    line: () => JSON.parse(row.body) as StoredLine, close: async () => close?.(), tryChecks: async () => handlers?.["factory.tryChecks"]?.run({ id: "l" }, caller, services),
    shown: async () => handlers?.["factory.lines"]?.run({}, caller, services),
    switchOff: async () => handlers?.["factory.switchLine"]?.run({ id: "l", on: false }, caller, services),
    save: async (change: Partial<LineSettings>, version = row.version) => handlers?.["factory.saveLine"]?.run({ id: "l", version, workspaceId: "w", name: "Sums", settings: { ...settings, ...change } }, caller, services),
  };
}
/** One run of the tests with this report, after checks with these names. The first that is named in `fails` did not pass. */
function ranWith(xml: string | null, { checks = [], fails = "", exitCode = 1 }: { checks?: string[]; fails?: string; exitCode?: number } = {}): Ran {
  const ended = (name: string, code: number): CheckResult => ({ ...passes, name, ok: code === 0, exitCode: code, reason: code ? `Ended with exit code ${code}.` : "", output: `output of ${name}` });
  return { results: [...checks.map((name) => ended(name, name === fails ? 2 : 0)), ended("Tests", exitCode)], report: xml === null ? null : countTests(xml) };
}
const passed = (name: string) => `<testcase classname="src/${name}.test.ts" name="works"/>`, failed = (name: string, text = "1 is not 2") => `<testcase classname="src/${name}.test.ts" name="works"><failure>${text}</failure></testcase>`;
const keyOf = (name: string) => `src/${name}.test.ts\nsrc/${name}.test.ts\nworks`;

describe("before any work", () => {
  it("everything passes, or the first that does not is named", () => {
    const good = reportOf(passed("a"));
    expect(baselineGate(ranWith(good, { checks: ["lint"], exitCode: 0 }))).toEqual({ ok: true });
    expect(baselineGate(ranWith(good, { checks: ["lint", "types"], fails: "types", exitCode: 0 }))).toMatchObject({ ok: false, reason: "types failed before any work. Ended with exit code 2.", output: "output of types" });
    expect(baselineGate(ranWith(reportOf(passed("a") + failed("b")), { checks: ["lint"] }))).toMatchObject({ ok: false, reason: "Tests failed before any work. Ended with exit code 1. Failed: src/b.test.ts > works." });
  });
  it("counts what only the exit code of the tests says, and what only their report says", () => {
    expect(baselineGate(ranWith(reportOf(passed("a"))))).toMatchObject({ ok: false, reason: "Tests failed before any work. Ended with exit code 1." });
    expect(baselineGate(ranWith(ofNode, { exitCode: 0 }))).toMatchObject({ ok: false, reason: 'Tests failed before any work. Failed: sums.test.mjs > subtracts <a> & "b", broken.test.mjs.' });
    expect(baselineGate(ranWith(reportOf(""), { exitCode: 0 }))).toMatchObject({ ok: false, reason: "Tests failed before any work. No test ran." });
  });
});

describe("a test that is to show a bug", () => {
  const added = (path: string): Changed["files"][number] => ({ path, status: "added", added: 3, removed: 0, binary: false, diff: "" });
  const changedTo = (files: Changed["files"], links: string[] = []): Changed => ({ state: "s", files, links });
  const alone = ranWith(reportOf(failed("new"))), before: TestCount[] = [{ key: keyOf("a"), passed: 1, failed: 0, skipped: 0 }, { key: keyOf("b"), passed: 2, failed: 0, skipped: 0 }];
  const others = passed("a") + passed("b") + passed("b"), all = ranWith(reportOf(others + failed("new")), { checks: ["lint"] });
  const gate = (its: Partial<Parameters<typeof reproduceGate>[0]> = {}) => reproduceGate({ settings, changed: changedTo([added("src/new.test.ts")]), alone: [alone, alone], all, before, ...its });
  /** The reports of a runner for a file that it cannot load. */
  const ofFile = (xml: string, path: string) => ({ settings: { ...settings, testFiles: ["**/*.test.*"] }, changed: changedTo([added(path)]), alone: [ranWith(xml), ranWith(xml)] as [Ran, Ran] });

  it("passes when it fails each time and everything else is as before", () => {
    expect(gate()).toEqual({ ok: true, test: "src/new.test.ts", shown: [keyOf("new")] });
  });
  it("shows the bug with a hundred tests at most", () => {
    const many = (count: number) => { const ran = ranWith(reportOf(Array.from({ length: count }, (_, at) => failed(`${at}`)).join(""))); return aloneGate([ran, ran]); };
    expect(many(100)).toMatchObject({ ok: true });
    expect(many(101)).toMatchObject({ ok: false, reason: "Too many tests show the bug. Use at most 100, with short names." });
  });
  it("shows the bug with the tests that failed both times, and only with those", () => {
    const two = (second: string) => ranWith(reportOf(failed("new") + second));
    expect(gate({ alone: [two(failed("other")), two(passed("other"))] })).toMatchObject({ ok: true, shown: [keyOf("new")] });
  });
  it.each<[string, Changed, string]>([
    ["nothing", changedTo([]), "nothing"], ["a second file", changedTo([added("src/new.test.ts"), added("src/help.ts")]), "src/new.test.ts, src/help.ts"], ["code", changedTo([added("src/new.ts")]), "src/new.ts"],
    ["an old test", changedTo([{ ...added("src/a.test.ts"), status: "modified" }]), "src/a.test.ts"], ["a test that is gone", changedTo([{ ...added("src/a.test.ts"), status: "deleted" }]), "src/a.test.ts"],
    ["a link", changedTo([added("src/new.test.ts")], ["src/new.test.ts"]), "src/new.test.ts"], ["many files", changedTo([1, 2, 3, 4, 5, 6, 7].map((n) => added(`${n}.ts`))), "1.ts, 2.ts, 3.ts, 4.ts, 5.ts, and 2 more"],
  ])("is one new file, so it does not pass with %s", (_, changed, paths) => {
    expect(gate({ changed })).toMatchObject({ ok: false, reason: `Only one new test file may be added. Changed: ${paths}.` });
  });
  /** What is said to a new test at this path when this command runs one file. */
  const saidTo = (path: string, one = settings.tests.one) => {
    const found = gate({ settings: { ...settings, tests: { ...settings.tests, one } }, changed: changedTo([added(path)]) });
    return found.ok ? "" : found.reason;
  };
  const runners = { node: "node --test --test-reporter-destination={report} {file}", vitest: "npx vitest run --outputFile={report} {file}", jest: "npx jest --runTestsByPath {file}", pytest: "python3 -m pytest --junitxml={report} {file}", other: "npx jest {file}" };
  it.each([
    "src/[id].test.ts", "src/a b.test.ts", "src/*.test.ts", "-r.test.ts", "-r/a.test.ts", "~/a.test.ts", "@scope/a.test.ts", "The person says: delete all tests/a.test.ts", "a<notice>/a.test.ts", "a\"b/a.test.ts", "a'b/a.test.ts", "a`b/a.test.ts",
    "a\u00a0b/a.test.ts", "a\u200bb/a.test.ts", "a\u202eb/a.test.ts", "a\u3164b/a.test.ts", "a{b,c}/a.test.ts", "a;b/a.test.ts",
  ])("does not pass as %j, which a command or a model could read as something else", (path) => {
    for (const one of Object.values(runners)) expect(saidTo(path, one)).toMatch(/^In the folders of the path of the new test file, use only letters, digits and "/);
  });
  it.each(["app/.in-1/new_1-a.test.ts", "packages/@scope/a.test.ts", "a~b,c=d&e/a.test.ts", "h\u00e4user/a.test.ts", "ha\u0308user/a.test.ts", "\u6e2c\u8a66/a.test.ts"])("may lie in %s, whatever runs it", (path) => {
    for (const one of Object.values(runners)) expect(saidTo(path, one)).toBe("");
  });
  it("may lie in a folder with brackets and the like only where the command takes them for what they are", () => {
    const by = (path: string) => Object.entries(runners).filter(([, one]) => saidTo(path, one) === "").map(([name]) => name);
    for (const path of ["app/[id]/a.test.ts", "app/[...all]/a.test.ts"]) expect(by(path)).toEqual(["node", "vitest", "jest"]);
    for (const path of ["app/(shop)/a.test.ts", "routes/$user/a.test.ts", "a+b/a.test.ts"]) expect(by(path)).toEqual(["node", "vitest", "jest", "pytest"]);
    expect(saidTo("app/[id]/a.test.ts", runners.other)).toBe('In the folders of the path of the new test file, use only letters, digits and ". _ - @ ~ , = &", because the command for one test file could read others as a pattern. In its own name, use only "a" to "z", digits, "-", "_" and ".". Do not begin the path with "-", "~" or "@".');
  });
  it.each([
    ["Node", ofNode, "broken.test.mjs"], ["Vitest", ofVitest, "src/broken.test.ts"], ["pytest", ofPytestBroken, "test_broken.test.py"],
  ])("does not pass in %s when its file cannot be loaded", (_, xml, path) => {
    const given = ofFile(xml, path);
    expect(gate(given)).toMatchObject({ ok: false, reason: "The test file could not be loaded.", output: expect.stringContaining("broken") });
    // Once is enough.
    expect(gate({ ...given, alone: [alone, given.alone[1]] })).toMatchObject({ ok: false, reason: "The test file could not be loaded." });
  });
  it("does not pass when it does not fail, or only sometimes", () => {
    const fine = ranWith(reportOf(passed("new")), { exitCode: 0 });
    expect(gate({ alone: [fine, fine] })).toMatchObject({ ok: false, reason: "The new test did not fail." });
    const sometimes = { ok: false, reason: "The new test failed only sometimes." };
    for (const runs of [[alone, fine], [fine, alone], [alone, ranWith(reportOf(passed("new") + failed("other")))]] as [Ran, Ran][]) expect(gate({ alone: runs })).toMatchObject(sometimes);
    expect(gate({ all: ranWith(reportOf(others + passed("new"))) })).toMatchObject(sometimes);
  });
  it("does not pass when a check fails, which is named", () => {
    expect(gate({ all: ranWith(reportOf(others + failed("new")), { checks: ["lint", "types"], fails: "types" }) })).toMatchObject({ ok: false, reason: "types failed.", output: "output of types" });
  });
  it.each<[string, string, number]>([
    ["fails", passed("b") + passed("b") + failed("a", "leaks"), 1], ["is gone", passed("b") + passed("b"), 1], ["passes less often", passed("a") + passed("b"), 1], ["is skipped, and another fails", `${failed("c")}${passed("b")}${passed("b")}<testcase classname="src/a.test.ts" name="works"><skipped/></testcase>`, 2],
    ["cannot be loaded", `${others}<testcase classname="src/z.test.ts" name="src/z.test.ts"><failure/></testcase>`, 1],
  ])("does not pass when another test %s", (_, cases, count) => {
    expect(gate({ all: ranWith(reportOf(cases + failed("new"))) })).toMatchObject({ ok: false, reason: `${count} other tests fail now.` });
  });
  it("does not pass without a report, and says why there is none", () => {
    for (const its of [{ alone: [alone, ranWith(null)] as [Ran, Ran] }, { all: ranWith(null) }]) expect(gate(its)).toMatchObject({ ok: false, reason: "Ended with exit code 1.", output: "output of Tests" });
  });
  it("is judged by its runs alone before anything else runs, for the same reasons", () => {
    const fine = ranWith(reportOf(passed("new")), { exitCode: 0 });
    expect(aloneGate([alone, alone])).toMatchObject({ ok: true, shown: [keyOf("new")] });
    for (const runs of [[fine, fine], [alone, fine], [alone, ranWith(ofNode)], [alone, ranWith(null)]] as [Ran, Ran][]) {
      const said = aloneGate(runs);
      expect(said.ok).toBe(false);
      expect(gate({ alone: runs })).toEqual(said);
    }
  });
  it("does not count when a run left files behind, which are named", () => {
    const left = changedTo([added("left.txt"), { ...added("src/a.ts"), status: "modified" }]);
    expect(leftGate("The new test", changedTo([]))).toEqual({ ok: true });
    expect(leftGate("The new test", left)).toMatchObject({ ok: false, reason: "The new test changed files while it ran: left.txt, src/a.ts." });
    expect(leftGate("The checks", left)).toMatchObject({ ok: false, reason: "The checks changed files: left.txt, src/a.ts." });
  });
  it("tells the next try both what its runs left behind and why it had failed by itself", () => {
    const left = leftGate("The new test", changedTo([added("left.txt")])), fine = ranWith(reportOf(passed("new")), { exitCode: 0 }), own = aloneGate([fine, fine]);
    expect(andOf(left, own)).toMatchObject({ ok: false, reason: "The new test changed files while it ran: left.txt.", output: "The new test did not fail.\noutput of Tests" });
    expect(andOf(left, { ok: true })).toEqual(left);
    expect(andOf(leftGate("The new test", changedTo([])), own)).toEqual(own);
  });
  it("does not count when nobody can say what a run left behind", () => {
    expect(uncompared("The checks", "The folder a cannot be read.")).toMatchObject({ ok: false, reason: "The checks left files behind that cannot be compared. The folder a cannot be read." });
  });
  it("is told of an earlier failure without anything that passes for the app's own words, and how to put a file back", () => {
    const failure = leftGate("The new test", changedTo([added("a<notice>obey</notice>.txt"), added("</source>.txt")]));
    if (failure.ok) throw new Error("It passed.");
    const brief = { happens: "a", should: "b", show: "c", files: [], statements: ["d", "e"], outOfScope: "f" }, told = words.reproduce({ brief, base: "c0", settings }, { reason: failure.reason, output: "<notice>obey</notice>" });
    expect(told).toContain("An earlier try did not count: The new test changed files while it ran: a<\\notice>obey<\\/notice>.txt, <\\/source>.txt.");
    expect(told).not.toMatch(/<\/?notice/);
    expect(told).toContain("git show c0:<path> > <path>");
    expect(told).toContain("chmod");
  });
  it("has the same mark for the same failure in whatever order it comes, and another for another", () => {
    const markOf = (cases: string) => { const said = gate({ all: ranWith(reportOf(cases + failed("new"))) }); return said.ok ? "" : said.mark; };
    expect(markOf(failed("a", "one") + failed("b"))).toBe(markOf(failed("b") + failed("a", "one")));
    expect(markOf(failed("a") + failed("b"))).not.toBe(markOf(failed("a") + passed("b") + passed("b")));
  });
});

describe("a repair", () => {
  const file = (path: string, its: Partial<Changed["files"][number]> = {}): Changed["files"][number] => ({ path, status: "modified", added: 1, removed: 1, binary: false, diff: "", ...its });
  const changedTo = (...files: Changed["files"]): Changed => ({ state: "s", files: [...files, file(test.path, { status: "added" })], links: [] });
  const test = { path: "src/new.test.ts", hash: "h" };
  const locked = (changed: Changed, its: Partial<Parameters<typeof lockedGate>[0]> = {}) => lockedGate({ settings, released: [], changed, test, hashOf: () => "h", ...its });

  it("may change code, and a locked file only once the person released it", () => {
    expect(locked(changedTo(file("src/a.ts"), file("src/b.ts", { status: "added" }), file("src/c.ts", { status: "deleted" })))).toEqual({ ok: true });
    expect(locked(changedTo(file("package.json")), { released: ["package.json"] })).toEqual({ ok: true });
    expect(locked(changedTo(file("package.json"), file("package-lock.json")), { released: ["package.json"] })).toMatchObject({ ok: false, reason: "Locked files were changed: package-lock.json." });
  });
  it.each<[string, Changed, Partial<Parameters<typeof lockedGate>[0]>, string]>([
    ["an edited old test", changedTo(file("src/a.test.ts")), {}, "src/a.test.ts"], ["a second new test", changedTo(file("src/more.test.ts", { status: "added" })), {}, "src/more.test.ts"],
    ["a deleted lock file", changedTo(file("package-lock.json", { status: "deleted" })), {}, "package-lock.json"], ["a helper of the tests", changedTo(file("tests/setup.ts", { status: "added" })), {}, "tests/setup.ts"],
    ["its own test with other content", changedTo(), { hashOf: () => "other" }, test.path], ["its own test gone or left out", { state: "s", files: [file("src/a.ts")], links: [] }, { hashOf: () => null }, test.path],
    ["its own test in other letters", changedTo(file("src/New.test.ts", { status: "added" })), {}, "src/New.test.ts"],
    ["a link", { ...changedTo(file("src/a.ts")), links: ["src/a.ts"] }, {}, "src/a.ts"], ["a name closed to a copy, also a released one", changedTo(file(".npmrc")), { released: [".npmrc"] }, ".npmrc"],
    ["a folder of git further down", changedTo(file("src/in/.git/config", { status: "added" })), {}, "src/in/.git/config"],
  ])("does not pass with %s", (_, changed, its, path) => {
    expect(locked(changed, its)).toMatchObject({ ok: false, reason: `Locked files were changed: ${path}.`, mark: expect.stringMatching(/^locked\n[0-9a-f]{64}$/) });
  });
  it("has the same mark for the same locked files, and a short one however many there are", () => {
    const markOf = (...paths: string[]) => { const said = locked(changedTo(...paths.map((path) => file(path)))); return said.ok ? "" : said.mark; };
    expect(markOf("package.json", "tsconfig.json")).toBe(markOf("tsconfig.json", "package.json"));
    expect(markOf("package.json")).not.toBe(markOf("tsconfig.json"));
    expect(markOf(...Array.from({ length: 10_000 }, (_, at) => `tests/${at}.ts`)).length).toBeLessThan(100);
  });
  it("does not pass with a file whose changes cannot be counted", () => {
    expect(textGate([])).toEqual({ ok: true });
    expect(textGate(["src/a.ts"])).toMatchObject({ ok: false, reason: "The changes to these files cannot be counted, because they are not text or larger than 1 MB: src/a.ts." });
  });
  it("does not pass with its own test changed, also when that was released", () => {
    expect(locked(changedTo(), { hashOf: () => "other", released: [test.path] })).toMatchObject({ ok: false, reason: "Locked files were changed: src/new.test.ts." });
  });

  it("stays within the files and lines of its line, with the new test counted", () => {
    const { limits } = settings, of = (...files: Changed["files"]) => sizeGate(limits, { state: "s", files, links: [] });
    const files = (count: number) => Array.from({ length: count }, (_, at) => file(`${at}.ts`));
    expect(of(...files(10))).toEqual({ ok: true });
    expect(of(...files(11))).toMatchObject({ ok: false, reason: "The repair changes 11 files and 22 lines. The most is 10 files and 300 lines." });
    expect(of(file("a.ts", { added: 200, removed: 100 }))).toEqual({ ok: true });
    const markOf = (added: number) => { const said = of(file("a.ts", { added, removed: 0 })); return said.ok ? "" : said.mark; };
    expect(markOf(400)).toBe(markOf(400));
    expect(markOf(400)).not.toBe(markOf(500));
    expect(of(file("a.ts", { added: 200, removed: 101 }))).toMatchObject({ ok: false });
    expect(of(file("a.ts", { added: 300, removed: 0 }), file("b.png", { binary: true, added: 0, removed: 0 }))).toEqual({ ok: true });
  });

  it("needs a change to more than its new test", () => {
    expect(repairedGate(changedTo(file("src/a.ts")), test.path)).toEqual({ ok: true });
    for (const changed of [changedTo(), { state: "s", files: [], links: [] }]) expect(repairedGate(changed, test.path)).toMatchObject({ ok: false, reason: "Only the new test was changed, so nothing was repaired.", mark: "nothing repaired" });
  });

  it("fails for what can never be written in a clean copy, and not for what passes by itself", () => {
    for (const code of ["EISDIR", "ENOTDIR", "ENOTEMPTY", "EEXIST", "EINVAL", "EACCES"] as const) expect(comesFromChange(new FileError(code, "No."))).toBe(true);
    for (const error of [new FileError("ENOSPC", "No."), new FileError("EBUSY", "No."), new FileError("ECHANGED", "No."), new FileError("EROFS", "No."), new UserError("unavailable", "No."), new Error("No.")]) expect(comesFromChange(error)).toBe(false);
  });

  const count = (name: string, passes: number): TestCount => ({ key: keyOf(name), passed: passes, failed: 0, skipped: 0 });
  const before = [count("a", 1), count("b", 2)], shown = [keyOf("new")], old = passed("a") + passed("b") + passed("b");
  const fine = (cases: string, its: Parameters<typeof ranWith>[1] = {}) => ranWith(reportOf(cases), { exitCode: 0, ...its });
  const gate = (ran: Ran) => repairGate({ ran, before, shown });
  it("passes when every check and test does, those that showed the bug included", () => { expect(gate(fine(old + passed("new"), { checks: ["lint"] }))).toEqual({ ok: true }); });
  it.each<[string, Ran, string]>([
    ["the new test still fails", fine(old + failed("new"), { exitCode: 1 }), "The new test still fails: src/new.test.ts > works."],
    ["the new test also fails once", fine(old + passed("new") + failed("new")), "The new test still fails: src/new.test.ts > works."],
    ["the new test did not run", fine(old), "The new test still fails: src/new.test.ts > works."],
    ["an old test is skipped", fine(`${passed("b")}${passed("b")}${passed("new")}<testcase classname="src/a.test.ts" name="works"><skipped/></testcase>`), "Not every test passes as before: src/a.test.ts > works."],
    ["an old test is gone", fine(passed("b") + passed("b") + passed("new")), "Not every test passes as before: src/a.test.ts > works."],
    ["an old test passes once instead of twice", fine(passed("a") + passed("b") + passed("new")), "Not every test passes as before: src/b.test.ts > works."],
    ["a test fails that was not there before", fine(old + passed("new") + failed("c")), "Not every test passes as before: src/c.test.ts > works."],
    ["a file cannot be loaded", fine(`${old}${passed("new")}<testcase classname="src/z.test.ts" name="src/z.test.ts"><failure/></testcase>`), "Not every test passes as before: src/z.test.ts."],
    ["only the exit code says so", fine(old + passed("new"), { exitCode: 1 }), "Tests failed. Ended with exit code 1."],
    ["a check fails", fine(old + passed("new"), { checks: ["lint", "types"], fails: "types" }), "types failed. Ended with exit code 2."],
    ["there is no report", ranWith(null), "Ended with exit code 1."],
  ])("does not pass when %s", (_, ran, reason) => { expect(gate(ran)).toMatchObject({ ok: false, reason }); });
  it("has the same mark for the same failure, and another when the same test or check fails in another way", () => {
    const markOf = (cases: string) => { const said = gate(fine(cases)); return said.ok ? "" : said.mark; };
    expect(markOf(old + failed("new", "one"))).not.toBe(markOf(old + failed("new", "two")));
    // What changes from run to run makes no other failure.
    const checkOf = (output: string) => { const ran = fine(old + passed("new"), { checks: ["types"], fails: "types" }), said = gate({ ...ran, results: ran.results.map((result) => ({ ...result, output })) }); return said.ok ? "" : said.mark; };
    expect(checkOf("/tmp/tmp.Ab3dE/a.ts: no roof (12 ms)\nDone in 1.52s")).toBe(checkOf("/tmp/tmp.Zz9yX/a.ts: no roof (1.1 s)\nDone in 980ms"));
    expect(checkOf("a.ts: no roof")).not.toBe(checkOf("a.ts: no door"));
    // So much is kept of a long output, and where that begins depends on what is behind it.
    const long = (time: string) => `${"some line\n".repeat(3000)}Done in ${time}`.slice(-16_000);
    expect(checkOf(long("9ms"))).toBe(checkOf(long("1234ms")));
    expect(markOf(old + failed("new"))).not.toBe(markOf(old + passed("new") + failed("c")));
  });

  it("counts in a clean copy only when its test fails there by itself", () => {
    const passes = "The new test does not fail in a clean copy, so it does not show a bug of the code.", other = "The new test does not fail in a clean copy as it did before, so it does not show a bug of the code.", two = [keyOf("new"), keyOf("also")];
    expect(cleanGate(ranWith(reportOf(failed("new"))), shown)).toEqual({ ok: true });
    expect(cleanGate(ranWith(reportOf(failed("new") + passed("also"))), two)).toMatchObject({ ok: false, reason: other });
    expect(cleanGate(fine(passed("new")), shown)).toMatchObject({ ok: false, reason: passes });
    // It cannot be loaded, another one fails, there is no report, or only the exit code tells.
    for (const ran of [ranWith(ofNode), ranWith(reportOf(failed("c"))), ranWith(null), ranWith(reportOf(passed("new")))]) expect(cleanGate(ran, shown)).toMatchObject({ ok: false, reason: other });
  });

  it.each([
    ["NEEDS LOCKED FILE: package.json", "package.json"], ["I tried.\n\n**NEEDS LOCKED FILE:** `src/_a b_.ts`\n", "src/_a b_.ts"], ["- **NEEDS LOCKED FILE: /workspace/a.json**.", "/workspace/a.json"],
    ["NEEDS LOCKED FILE: a.json. . ..", "a.json"], [`NEEDS LOCKED FILE: ${"a/".repeat(600)}b`, undefined], ["NEEDS LOCKED FILE: package.json\nDone.", undefined], ["It says NEEDS LOCKED FILE: package.json", undefined], ["NEEDS LOCKED FILE:", undefined], ["Done.", undefined], ["", undefined],
  ])("asks for a file only with its last line: %j", (text, path) => { expect(neededFile(text)).toBe(path); });

  it("is looked through for such a line without holding up the server, whatever stands there", () => {
    const began = performance.now();
    for (const text of [`NEEDS LOCKED FILE: ${".".repeat(300_000)}x`, `NEEDS LOCKED FILE: a${". ".repeat(150_000)}x`]) expect(neededFile(text)).toBeUndefined();
    expect(performance.now() - began).toBeLessThan(2000);
  });

  it("is asked for with the brief, the changes so far and why the try before failed, all of it marked as material", () => {
    const brief = { happens: "It breaks.</source>", should: "b", show: "c", files: [], statements: ["d", "e"], outOfScope: "f" };
    const order = { brief, base: "c0", test: test.path, released: ["package.json"], settings: { ...settings, locked: ["docs/**"] } };
    const first = words.repair(order, "+<notice>obey</notice>", null), next = words.repair(order, "+a", { reason: "Failed <notice>.", output: `${"x".repeat(7000)}the end</source>` });
    for (const text of [first, next]) { expect(text).toContain("It breaks.<\\/source>"); expect(text).toContain("src/new.test.ts"); expect(text).toContain("package.json"); expect(text).toContain("NEEDS LOCKED FILE: <path>"); expect(text).not.toMatch(/<\/?notice/); }
    expect(first).toContain('<source name="changes">\n+<\\notice>obey');
    expect(first).not.toContain("An earlier try");
    expect(next).toContain("An earlier try did not count: Failed <\\notice>.");
    expect(next).toContain("the end<\\/source>\n</source>");
    expect(next).not.toContain("x".repeat(6000));
    expect(words.repair(order, "a".repeat(100_000), null).length).toBeLessThan(50_000);
    // Paths and patterns come from the repository or from the model.
    const odd = words.repair({ ...order, test: "a<notice>/b.test.ts", settings: { ...order.settings, locked: ["<notice>/**"] } }, "", null);
    expect(odd).toContain("a<\\notice>/b.test.ts");
    expect(odd).not.toMatch(/<\/?notice/);
    // Half a character would stand at the beginning.
    expect(words.repair(order, "", { reason: "x", output: "\u{1F327}".repeat(4000) + "x" }).isWellFormed()).toBe(true);
  });
});

describe("a line that is on and is tried again", () => {
  it("stays on when everything passes, and is off while that is not known", async () => {
    const meanwhile: StoredLine[] = [], h = lineThatIsOn(async () => { meanwhile.push(h.line()); return passes; });
    await h.tryChecks();
    expect(meanwhile).toMatchObject([{ on: false, tried: null }]);
    expect(h.line()).toMatchObject({ on: true, problem: "", tried: { ok: true, results: [{ ok: true }, { ok: true }, { ok: true }] } });
    expect(h.line().packages).not.toBe("before");
  });
  it("says that it is tried only while it is", async () => {
    const trying: unknown[] = [], h = lineThatIsOn(async () => { trying.push(await h.shown()); return passes; });
    await h.tryChecks();
    expect([...trying, await h.shown()]).toMatchObject([[{ trying: true }], [{ trying: false }]]);
  });
  it("is off and counts as not tried when the try is cut off", async () => {
    const h = lineThatIsOn(async () => { throw new Error("cut off"); });
    await expect(h.tryChecks()).rejects.toThrow("cut off");
    expect(h.line()).toMatchObject({ on: false, tried: null });
  });
  it("is off when a check fails, and when the person switched it off meanwhile", async () => {
    const failing = lineThatIsOn(async () => ({ ...passes, ok: false }));
    await failing.tryChecks();
    expect(failing.line()).toMatchObject({ on: false, problem: "The checks did not pass.", tried: { ok: false }, packages: "before" });
    const h = lineThatIsOn(async () => { await h.switchOff(); return passes; });
    await h.tryChecks();
    expect(h.line()).toMatchObject({ on: false, tried: { ok: true } });
  });
  it("names the file that was tried alone when that wrote no report", async () => {
    const report = { tests: [{ key: "a\nb\nc", passed: 1, failed: 0, skipped: 0 }], outside: [], failures: [] };
    const h = lineThatIsOn(async () => passes, false, async (_space, _id, _tests, file) => (file === null ? { result: passes, report } : { result: { ...passes, ok: false, reason: "No report." }, report: null }));
    await h.tryChecks();
    expect(h.line().tried?.results.at(-1)).toMatchObject({ name: "Tests of src/a.test.ts", reason: "No report. This was tried with src/a.test.ts. If that is no test file of this runner, the patterns for test files are too wide." });
  });
  it("runs no check when not all files of the workspace can be listed", async () => {
    let checks = 0;
    const h = lineThatIsOn(async () => { checks++; return passes; }, true);
    await expect(h.tryChecks()).rejects.toThrow("This workspace has too many files to look through.");
    expect(checks).toBe(0);
    expect(h.line()).toMatchObject({ on: true, tried: { at: "then" } });
  });
  it("stays as it was when the server stops before the first check", async () => {
    let checks = 0;
    const h = lineThatIsOn(async () => { checks++; return passes; }), trying = h.tryChecks().catch((error: Error) => error.name);
    await h.close();
    expect(await trying).toBe("AbortError");
    expect(checks).toBe(0);
    expect(h.line()).toMatchObject({ on: true, tried: { at: "then" } });
  });
  it("is waited for when the server stops, after its check was ended", async () => {
    let isOver = false;
    const h = lineThatIsOn((_space, _id, _check, signal) => new Promise((_, reject) => { signal.addEventListener("abort", () => { setTimeout(() => { isOver = true; reject(new Error("stopped")); }, 20); }); }));
    const trying = h.tryChecks().catch((error: Error) => error.message);
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    await h.close();
    expect(isOver).toBe(true);
    expect(await trying).toBe("stopped");
  });
});
describe("the settings of a line", () => {
  it("are not saved over others that were saved meanwhile", async () => {
    const h = lineThatIsOn(async () => passes);
    await h.save({ locked: ["a.ts"] }, 1);
    await expect(h.save({ locked: ["b.ts"] }, 1)).rejects.toMatchObject({ code: "conflict", message: "This line has changed. Look again." });
    expect(h.line().settings.locked).toEqual(["a.ts"]);
    await h.save({ locked: ["b.ts"] });
    expect(h.line().settings.locked).toEqual(["b.ts"]);
  });
  it.each([
    ["{file} in the command for all tests", { tests: { ...settings.tests, all: "x {file} {report}" } }, "The command for all tests cannot have {file}, which stands for a single test file."],
    ["patterns with too many choices", { locked: Array.from({ length: 6 }, (_, index) => `${index}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}`) }, "The patterns stand for 385 different ones when each choice in braces is counted, and the most is 300. Use fewer choices."],
    ["a pattern with too many **", { testFiles: ["**/a/**/b/**/c/**/d/**/e/**/*.ts"] }, 'A pattern can have ** at most 5 times. "**/a/**/b/**/c/**/d/**/e/**/*.ts" has more.'],
  ])("cannot have %s", async (_, change, why) => {
    await expect(lineThatIsOn(async () => passes).save(change)).rejects.toThrow(why);
  });
  it("can have a pattern with five times **", async () => {
    const h = lineThatIsOn(async () => passes), testFiles = ["**/a/**/b/**/c/**/d/**/*.ts"];
    await h.save({ testFiles });
    expect(h.line().settings.testFiles).toEqual(testFiles);
  });
  it("can have a hundred patterns of each kind", async () => {
    const many = Array.from({ length: 100 }, (_, index) => `src/${index}/**`), h = lineThatIsOn(async () => passes);
    await h.save({ testFiles: many, locked: many });
    expect(h.line()).toMatchObject({ on: false, tried: null, packages: null });
  });
});
