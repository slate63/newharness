import type { Skill } from "@newharness/protocol";
import { useState } from "react";
import { LookAtOffer, OfferLists } from "../helpers/offers.tsx";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { pickFiles, useHostBlock } from "../host.ts";
import { attempt } from "../state/calls.ts";
import { lookForNewer } from "../state/skill-sources.ts";
import { routeAddress } from "../state/route.ts";
import { reviewFile, reviewFolder, updateSkill, useSkillList } from "../state/skills.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Switch } from "../ui/field.tsx";
import { formatTokens } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Badge, Loading } from "../ui/parts.tsx";
import { Discover } from "./discover.tsx";
import { useCommandsProblem } from "./facts.tsx";
import { AddressDialog, Problems } from "./from-address.tsx";
import { NewSkillDialog } from "./new-skill.tsx";
import { SkillDetail } from "./skill-detail.tsx";

const words = strings.skills, more = strings.skillSources;
const sources: Skill["source"][] = ["user", "project", "plugin", "bundled"];

/** Stands where the id of a skill would, which always holds a colon. Shows skills to add instead of those that are there. */
const discoverId = "discover";

export function SkillsScreen({ id, projectId }: { id: string | null; projectId: string | null }) {
  const discover = id === discoverId;
  const list = useSkillList(projectId);
  const skill = list?.find((each) => each.id === id);
  return (
    <>
      <ScreenHead title={skill?.name ?? words.title}>{id !== null && !discover && <a className="button button-quiet button-small" href={routeAddress(projectId === null ? { screen: "skills", id: null } : { screen: "project", id: projectId })}><Icon name="chevronLeft" size={16} />{projectId === null ? words.back : strings.projects.title}</a>}</ScreenHead>
      <div className="screen-body">
        {(id === null || discover) && (
          <nav className="segments" aria-label={more.tabs}>
            <a className="button button-plain button-small" href={routeAddress({ screen: "skills", id: null })} aria-current={discover ? undefined : "page"}>{more.own}</a>
            <a className="button button-plain button-small" href={routeAddress({ screen: "skills", id: discoverId })} aria-current={discover ? "page" : undefined}>{more.discover}</a>
          </nav>
        )}
        {discover ? <Discover /> : !list ? <Loading /> : id === null ? <SkillList list={list} /> : skill ? <SkillDetail key={skill.id} skill={skill} /> : <p>{words.gone}</p>}
      </div>
    </>
  );
}

function SkillList({ list }: { list: Skill[] }) {
  const [query, setQuery] = useState("");
  const [problems, setProblems] = useState<{ name: string; text: string }[]>([]);
  const noCommands = useCommandsProblem();
  const wanted = query.trim().toLowerCase();
  const found = wanted ? list.filter((skill) => `${skill.name} ${skill.description}`.toLowerCase().includes(wanted)) : list;
  return (
    <>
      <p>{words.lead}</p>
      {noCommands && <p className="help">{noCommands}</p>}
      <div className="skill-actions">
        <AddSkill projectId={null} />
        {list.some(({ origin }) => origin) && <ActionButton icon="retry" busyLabel={more.lookingForNewer} action={() => attempt(async () => { setProblems([]); setProblems(await lookForNewer()); })}>{more.lookForNewer}</ActionButton>}
        <div className="search"><Icon name="search" size={16} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={words.search} placeholder={words.search} /></div>
      </div>
      <Problems list={problems} />
      <p className="visually-hidden" role="status">{wanted ? strings.menu.hits(found.length) : ""}</p>
      {wanted && found.length === 0 && <p className="empty">{words.noHits}</p>}
      {sources.map((source) => {
        const group = found.filter((skill) => skill.source === source).toSorted((a, b) => Number(b.pinned) - Number(a.pinned) || a.name.localeCompare(b.name));
        if (group.length === 0 && (source !== "user" || wanted)) return null;
        return (
          <section key={source} aria-label={words.groups[source]}>
            <h2 className="group-title">{words.groups[source]}</h2>
            {group.length === 0 ? <p className="empty">{words.empty}</p> : <ul className="rows">{group.map((skill) => <SkillRow key={skill.id} skill={skill} />)}</ul>}
          </section>
        );
      })}
      {!wanted && <OfferLists kind="skill" have={list.filter(({ source }) => source === "user" || source === "project").map(({ id, name }) => ({ kind: "skill", id, name }))} />}
    </>
  );
}

/** The ways to add a skill, to all conversations or to one project. */
export function AddSkill({ projectId }: { projectId: string | null }) {
  const [writing, setWriting] = useState(false);
  const [asking, setAsking] = useState(false);
  const noFile = useHostBlock("pick-file");
  const noFolder = useHostBlock("pick-folder");
  const pickFile = async (): Promise<void> => {
    const [file] = await pickFiles({ accept: ".zip,.skill,.md" });
    if (file) await reviewFile(file, projectId);
  };
  return (
    <>
      <Button look={projectId === null ? "primary" : "plain"} icon="plus" needsServer onClick={() => setWriting(true)}>{words.create}</Button>
      <ActionButton icon="up" hint={words.uploadHint} blocked={noFile} action={pickFile}>{words.uploadFile}</ActionButton>
      <ActionButton icon="up" blocked={noFolder} action={async () => reviewFolder(await pickFiles({ folder: true }), projectId)}>{words.uploadFolder}</ActionButton>
      <Button icon="link" needsServer onClick={() => setAsking(true)}>{more.fromAddress}</Button>
      {asking && <AddressDialog projectId={projectId} onClose={() => setAsking(false)} />}
      {writing && <NewSkillDialog projectId={projectId} onClose={() => setWriting(false)} />}
    </>
  );
}

export function SkillRow({ skill }: { skill: Skill }) {
  const { id, name, description, enabled, pinned, shadowedBy, tokens, missingTools, warnings, licence, origin, newer } = skill;
  return (
    <li className="row-card">
      <div className="row-main">
        <h3><a href={routeAddress({ screen: "skills", id, ...(skill.projectId !== null && { projectId: skill.projectId }) })}>{name}</a></h3>
        <p className="skill-text">{description}</p>
        <p className="facts"><span>{words.tokens(formatTokens(tokens))}</span>{licence && <span>{licence}</span>}{origin && <span>{origin.repository}</span>}{skill.pathTriggers.length > 0 && <span>{words.pathTriggers} <code>{skill.pathTriggers.join(", ")}</code></span>}</p>
        <p className="badges">
          {newer && <Badge tone="accent">{more.newer}</Badge>}
          {pinned && <Badge tone="accent">{words.pinned}</Badge>}
          {skill.offer?.newer && <Badge tone="warn">{strings.offers.newer}</Badge>}
          {shadowedBy && <Badge tone="warn">{words.shadowed(groupName(shadowedBy))}</Badge>}
          {warnings.length > 0 && <Badge tone="warn">{words.warningCount(warnings.length)}</Badge>}
          {missingTools.length > 0 && <Badge>{words.lacks(missingTools.join(", "))}</Badge>}
        </p>
      </div>
      <div className="row-actions">
        {skill.offer?.newer && <LookAtOffer newer offer={{ id: skill.offer.id, kind: "skill", name }} />}
        <PinButton id={id} pinned={pinned} name={name} />
        <Switch hideLabel label={words.enable(name)} checked={enabled} onChange={(on) => attempt(() => updateSkill(id, { enabled: on }))} />
      </div>
    </li>
  );
}

export function PinButton({ id, pinned, name }: { id: string; pinned: boolean; name: string }) {
  return <ActionButton small look="quiet" icon="pin" aria-pressed={pinned} aria-label={`${words.pin} ${name}`} hint={words.pinHelp} action={() => attempt(() => updateSkill(id, { pinned: !pinned }))}>{pinned ? words.unpin : words.pin}</ActionButton>;
}

/** Shadowing is reported by source name; fall back to what the server said. */
const groupName = (source: string): string => words.groups[source as Skill["source"]] ?? source;
