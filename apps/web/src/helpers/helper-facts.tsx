import type { OwnHelper } from "@newharness/protocol";
import { Fact, Names } from "../skills/facts.tsx";
import { strings } from "../strings.ts";
import { Notice } from "../ui/parts.tsx";

const words = strings.helpers;

/** What a file says beyond the form, and what the server found odd in it. */
export function HelperFacts({ helper: { problem, warnings, unused, skills, servers, mode } }: { helper: OwnHelper }) {
  return (
    <>
      {problem && <Notice tone="error">{problem}</Notice>}
      {warnings.length > 0 && <Notice tone="warn"><strong>{strings.skills.warnings}</strong><ul className="plain-list">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></Notice>}
      {unused.length > 0 && <p className="help">{words.unused(unused.join(", "))}</p>}
      {(skills.length > 0 || servers.length > 0 || mode) && (
        <dl className="facts-list">
          {skills.length > 0 && <Fact name={words.skills}><Names list={skills} /></Fact>}
          {servers.length > 0 && <Fact name={words.servers}><Names list={servers} /></Fact>}
          {mode && <Fact name={words.mode}>{strings.agent.modes[mode]}</Fact>}
        </dl>
      )}
    </>
  );
}

/** What it can do, in a few words. */
export function rightsOf({ tools }: OwnHelper): string {
  const [files, commands] = [tools.includes("edit") || tools.includes("write"), tools.includes("run")];
  return files && commands ? words.rights.both : files ? words.rights.files : commands ? words.rights.commands : tools.length ? words.rights.look : words.rights.none;
}
export const modelOf = ({ model }: OwnHelper): string => (Object.hasOwn(words.models, model) ? words.models[model as keyof typeof words.models] : model);
