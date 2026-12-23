import { describe, expect, it } from "vitest";
import { looksOnly } from "./looks-only.ts";

const looks = (command: string, git = true) => looksOnly(command, { git });

describe("a command that only looks", () => {
  it.each([
    "ls", "ls -la src | head -5", "ls -la --color=always src/app", "pwd", "cat 'a b.txt'", "cat \"a b.txt\" c.txt", "cat -n src/a.ts | head -n 20 | tail -n 5", "cat -- a.txt",
    "head -n5 a", "head -n -5 a", "tail -20 a.log", "tail -n +5 a", "wc -l a b", "wc", "grep -rn 'a|b' .", "grep -rn \"a b\" src", "grep -rniE '^(import|export) .*\\$' src", "grep -A 3 -B2 -e 'x' a",
    "grep -rn '/api/users' src", "grep -n 'rm -rf /' notes.md", "grep --include='*.ts' -rl x .", "grep 'one\ntwo' a", "rg -n --hidden -g '!dist' 'x*' src", "rg --files -t ts", "rg '/api/' /workspace/src",
    "sort -rn a", "sort -t , -k 2,3 a | uniq -c | sort -rn | head", "sort -k2nr a", "uniq -c a", "cut -d ' ' -f1,3 a", "cut -d '' -f1 a", "diff -ru a b", "diff -U5 a b", "stat -c '%s %n' a", "stat a", "file --mime-type a.bin",
    "cat /attachments/report.txt", "head /spill/bg1.txt", "ls /skills/x /received /tmp", "cat ./a/../b", "ls Übersicht.txt",
    "git status", "git status -sb --porcelain", "git status -uno", "git diff --stat", "git diff --staged -- src/a.ts", "git diff main..fix -U5", "git log --oneline -n 5", "git log -5 --format='%h %an %s'", "git log -S'needle' -- src",
    "git log --all --graph --since=2.weeks", "git show HEAD:src/a.ts | head -5", "git show --stat HEAD^",
  ])("runs without a question: %s", (command) => expect(looks(command)).toBe(true));
});

describe("a command that may do more", () => {
  const refused = (name: string, commands: string[]) => it.each(commands)(`${name}: %j`, (command) => expect(looks(command)).toBe(false));

  refused("writes or starts another", ["ls > x", "ls >x", "ls >> x", "ls 2>&1", "cat < a", "cat << x", "cat <(rm a)", "cat a && rm a", "cat a || rm a", "cat a; rm a", "cat a & rm a", "ls |& rm a", "cat a\nrm a", "cat a\r\nrm a", "ls | rm a", "ls | xargs rm", "ls | tee x", "ls |", "| ls", "ls || ls", "ls | | cat", "", "   "]);
  refused("has the shell put something in", ["cat $(x)", "cat `x`", "cat \"$(x)\"", "cat \"`x`\"", "cat $HOME", "cat \"$HOME\"", "cat ${x}", "cat $'a'", "cat $\"a\"", "cat $((1))", "{ ls; }", "(ls)", "ls {a,b}", "ls -{l,a}", "cat a\\ b", "cat \"a\\\"b\"", "l\\s", "ls \\\nx", "cat \"a\nb\""]);
  refused("has the shell make names", ["rg x *", "sort *", "sort ?oa", "cat [ab]*", "ls ~", "ls ~root", "ls a*", "git log -- *", "git show HEAD~1", "cat +(a)"]);
  refused("hides its end behind a comment", ["ls # x", "ls #'\nrm x'", "ls #\"\nrm x\"", "ls | cat #'\nrm x\n'"]);
  refused("is not closed", ["cat 'a", "cat \"a", "cat 'a' \"", "cat 'a''"]);
  refused("is another program", ["X=1 ls", "PATH=. ls", "ls | X=1 cat a", "/tmp/ls", "./cat a", "/bin/ls", "../ls", "find . -delete", "awk 1 x", "sed -i s/a/b/ a", "less a", "env ls", "command ls", "exec ls", "time ls", "! ls", "bash -c ls", "LS", "''", "'' ls", "ls'' a", "g'i't status", "\"ls\"", "constructor", "__proto__ x", "toString"]);
  refused("writes by an option", ["sort -o a a", "sort -oa a", "sort -ro a a", "sort a -o a", "sort --output=a a", "sort --output a a", "sort --outp=a a", "sort -- a -oa", "uniq a b", "uniq -c a b", "uniq - b", "uniq -f 1 a b", "uniq -- a b", "file -C -m a", "file -bC", "file --compile", "file -p a"]);
  refused("starts a program by an option", ["sort --compress-program=sh a", "sort --compress-program sh a", "sort --comp=sh a", "sort -T . a", "rg --pre sh x", "rg --pre=sh x", "rg x --pre=sh", "rg '--pre=sh' x", "rg \"--pr\"e=sh x", "rg -n --hostname-bin sh x", "rg -z x", "rg -nz x", "rg --search-zip x", "rg -- x --pre=sh", "diff -l a b", "diff --paginate a b", "file -z a"]);
  refused("takes names from a file, or follows links", ["wc --files0-from=a", "sort --files0-from=a", "grep -f a b", "rg -f a b", "rg --ignore-file a b", "file -f a", "diff --from-file=/a b", "grep -R x .", "rg -L x", "rg --follow x", "ls -L", "stat -L a", "file -L a"]);
  refused("does not end", ["tail -f x", "tail -F x", "tail -qf x", "tail -5f x", "tail +5f x", "tail -fn 5 x", "tail --follow x", "tail --follow=name x", "tail --fol x", "tail --retry x", "cat /dev/zero"]);
  refused("reads outside the folders", ["cat /etc/hosts", "cat ../x", "cat a/../../etc/x", "ls /", "ls ..", "cat /workspace/../etc/x", "cat /workspacex", "cat /proc/self/environ", "cat '/run/egress.sock'", "head -n 5 /usr/x", "rg --files /usr", "grep -e x /etc/hosts", "grep x /etc/hosts", "git diff /etc/a /etc/b", "git diff -- ../x", "sort -k 2 /etc/x", "cat -- /etc/x"]);
  refused("is git with more", [
    "git", "git -c core.pager=x log", "git -C /tmp log", "git --git-dir=x log", "git --exec-path=. log", "git -p log", "git 'status --x'", "git push", "git commit -m x", "git add -A", "git fetch", "git grep -O x", "git branch", "git stat", "git Status",
    "git diff --output=x", "git diff --output x", "git log --outp=x", "git diff --ext-diff", "git show --ext-diff", "git log --ext", "git diff --textconv", "git show --textconv", "git diff --no-index a b", "git diff -Ox", "git diff -pOx", "git log --show-signature", "git log --show-sig",
    "git log --format='%h %G?'", "git log --format=%GK", "git log --pretty=format:%+GS", "git log --stdin", "git log --remerge-diff", "git diff --submodule=diff", "git diff --ignore-submodules=none", "git status --ignore-submodules=none", "git status -v --x", "git diff | git apply", "git log -- a --output=x",
  ]);
  refused("holds characters that are not what they seem", ["ls\tx", "ls\u00a0x", "cat 'a\u202eb'", "cat 'a\u200bb'", "cat 'a\u2028b'", "cat 'a\u0000b'", "cat 'a\u001bb'", "cat 'a\rb'", "ls\u3000x", "cat \ud800", "ls \u0007", "cat 'a\tb'"]);
  refused("wants a value and has none, or one that looks like an option", ["head -n", "sort -k", "grep -e", "grep -e --include=x a", "grep -A -r x", "rg -g -- --pre=sh", "cut -d --output-delimiter=x a", "head --x", "ls --"  + "colour"]);

  it("when it is very long, and says so at once", () => {
    const started = performance.now();
    for (const command of [`cat ${"a".repeat(1_000_000)}`, "ls | ".repeat(500_000), `cat ${"'".repeat(1_000_001)}`, `cat${" ".repeat(1_000_000)}a`]) expect(looks(command)).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  });
  it("when it is git and the repository's config is not the server's", () => {
    for (const command of ["git status", "git diff --stat", "ls | git log", "git log | head -3"]) expect(looks(command, false), command).toBe(false);
    expect(looks("grep git a | cat", false)).toBe(true);
  });
});
