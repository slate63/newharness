import type { Skill, SkillScan } from "@newharness/protocol";
import type { ReactNode } from "react";
import { serverInfo } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Notice } from "../ui/parts.tsx";

const words = strings.skills;

/** Why commands cannot run on this server, or null when they can, in the sandbox or in the built-in shell. */
export const useCommandsProblem = (): string | null => useStore(serverInfo, ({ info }) => {
  if (!info) return null;
  const { engine, reason } = info.commands ?? { engine: info.sandbox.available ? "sandbox" : "none", reason: info.sandbox.reason };
  return engine === "none" ? words.noCommands(reason) : null;
});
/** Why git cannot work with workspaces on this server, or null when it can. */
export const gitProblemOf = ({ info }: ReturnType<typeof serverInfo.get>): string | null => (info && !(info.git ?? info.sandbox.available) ? strings.place.gitNeedsSandbox(info.commands?.reason || info.sandbox.reason) : null);
export const useGitProblem = (): string | null => useStore(serverInfo, gitProblemOf);

export const Fact = ({ name, children }: { name: string; children: ReactNode }) => <div><dt>{name}</dt><dd>{children}</dd></div>;
export const Names = ({ list }: { list: string[] }) => <ul className="names">{list.map((each) => <li key={each}><code>{each}</code></li>)}</ul>;

/** The parts of a check that a person should read before trusting a skill. The same for an upload and an installed one. */
export function Cautions({ skill, heading: Heading, consent }: { skill: Skill | SkillScan; heading: "h2" | "h3"; consent?: ReactNode }) {
  const { warnings, missingTools, unsupported, loadCommands } = skill;
  return (
    <>
      {warnings.length > 0 && <Notice tone="warn"><strong>{words.warnings}</strong><ul className="plain-list">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></Notice>}
      {loadCommands.length > 0 && (
        <section className="load-commands" aria-label={words.commands}>
          <Heading>{words.commands}</Heading>
          <p className="help">{words.commandsHelp}</p>
          <pre className="subject" tabIndex={0}><code>{loadCommands.join("\n")}</code></pre>
          {consent}
        </section>
      )}
      {(missingTools.length > 0 || unsupported.length > 0) && (
        <dl className="facts-list">
          {missingTools.length > 0 && <Fact name={words.missingTools}><Names list={missingTools} /></Fact>}
          {unsupported.length > 0 && <Fact name={words.unsupported}><Names list={unsupported} /></Fact>}
        </dl>
      )}
    </>
  );
}
