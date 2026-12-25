import type { Result, Skill } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { LookAtOffer, OfferDialog, useMayOffer, useMyOffer } from "../helpers/offers.tsx";
import { attempt, call, explain } from "../state/calls.ts";
import { go, routeAddress } from "../state/route.ts";
import { loadSkills, reviewFetched, updateSkill } from "../state/skills.ts";
import { useLoadedOffers } from "../state/offers.ts";
import { useStore } from "../state/store.ts";
import { link } from "../state/session.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { Switch } from "../ui/field.tsx";
import { formatTokens } from "../ui/format.ts";
import { ActionButton, Badge, CopyButton, Loading, Notice } from "../ui/parts.tsx";
import { Cautions, Fact, Names, useCommandsProblem } from "./facts.tsx";
import { OriginFacts } from "./scan-dialog.tsx";

const words = strings.skills;
type Contents = Result<"skills.contents">;

export function SkillDetail({ skill }: { skill: Skill }) {
  const [removing, setRemoving] = useState(false);
  const [offering, setOffering] = useState(false);
  useLoadedOffers();
  const mayOffer = useMayOffer();
  const offered = useMyOffer({ kind: "skill", id: skill.id, name: skill.name });
  const noCommands = useCommandsProblem();
  const { id, name, source, enabled, pinned, shadowedBy, modelMayActivate, userMayActivate } = skill;
  const starters = [modelMayActivate && words.model, userMayActivate && words.person].filter(Boolean).join(", ");
  const uninstall = async (): Promise<void> => {
    const gone = await attempt(async () => { await call("skills.uninstall", { id }); return true; });
    setRemoving(false);
    if (!gone) return;
    go(skill.projectId === null ? { screen: "skills", id: null } : { screen: "project", id: skill.projectId });
    await attempt(loadSkills);
  };
  return (
    <>
      <p>{skill.description}</p>
      {shadowedBy && <Notice tone="warn">{words.shadowed(words.groups[shadowedBy as Skill["source"]] ?? shadowedBy)}</Notice>}
      {skill.newer && <Notice action={<ActionButton small busyLabel={strings.skillSources.looking} action={() => attempt(() => reviewFetched({ from: "installed", skillId: id, newest: false }, skill.projectId))}>{strings.skillSources.seeNewer}</ActionButton>}>{strings.skillSources.newer}</Notice>}
      {skill.offer?.newer && <Notice tone="warn" action={<LookAtOffer newer offer={{ id: skill.offer.id, kind: "skill", name }} />}>{strings.offers.newer}</Notice>}
      <div className="skill-switches">
        <Switch label={words.enabled} checked={enabled} onChange={(on) => attempt(() => updateSkill(id, { enabled: on }))} />
        <Switch label={words.pinned} help={words.pinHelp} checked={pinned} onChange={(on) => attempt(() => updateSkill(id, { pinned: on }))} />
      </div>
      <Cautions heading="h2" skill={skill} consent={<Switch label={words.consent} help={words.consentHelp} checked={skill.loadConsent} onChange={(on) => attempt(() => updateSkill(id, { loadConsent: on }))} />} />
      {noCommands && <p className="help">{noCommands}</p>}
      <section aria-label={words.about}>
        <h2 className="group-title">{words.about}</h2>
        <dl className="facts-list">
          <Fact name={words.source}>{words.groups[source]}</Fact>
          <Fact name={words.licence}>{skill.licence || words.noLicence}</Fact>
          {skill.compatibility && <Fact name={words.compatibility}>{skill.compatibility}</Fact>}
          <Fact name={words.size}>{words.tokens(formatTokens(skill.tokens))}</Fact>
          <Fact name={words.startedBy}>{starters || words.nobody}</Fact>
          {skill.argumentHint && <Fact name={words.argumentHint}><code>{skill.argumentHint}</code></Fact>}
          {skill.pathTriggers.length > 0 && <Fact name={words.pathTriggers}><Names list={skill.pathTriggers} /></Fact>}
          <Fact name={words.tools}>{skill.tools.length > 0 ? <Names list={skill.tools} /> : words.noTools}</Fact>
        </dl>
        {skill.origin && <OriginFacts origin={skill.origin} />}
        {skill.separateContext && <p className="help">{words.separate}</p>}
      </section>
      <SkillFiles id={id} />
      {source === "plugin" && <p className="help">{strings.plugins.goes} <a href={routeAddress({ screen: "settings", section: "plugins" })}>{strings.plugins.toPlugins}</a></p>}
      {source !== "bundled" && source !== "plugin" && (
        <p className="row-actions">
          {mayOffer && <Button icon="people" needsServer onClick={() => setOffering(true)}>{offered ? strings.offers.renew : strings.offers.offer}</Button>}
          <Button look="danger" needsServer onClick={() => setRemoving(true)}>{words.uninstall}</Button>
        </p>
      )}
      {offering && <OfferDialog what={{ kind: "skill", id, name }} before={offered} onClose={() => setOffering(false)} />}
      {removing && <ConfirmDialog danger title={words.uninstallTitle(name)} text={words.uninstallText} action={words.uninstall} onClose={() => setRemoving(false)} onConfirm={() => void uninstall()} />}
    </>
  );
}

function SkillFiles({ id }: { id: string }) {
  const [state, setState] = useState<{ files: Contents | null; problem: string | null }>({ files: null, problem: null });
  const online = useStore(link, ({ status }) => status === "open");
  useEffect(() => {
    if (!online) return;
    let wanted = true;
    call("skills.contents", { id }).then((files) => wanted && setState({ files, problem: null }), (error: unknown) => wanted && setState({ files: null, problem: explain(error) }));
    return () => {
      wanted = false;
    };
  }, [id, online]);
  if (state.problem) return <Notice tone="error">{state.problem}</Notice>;
  if (!state.files) return <Loading />;
  const manifest = state.files.find((file) => file.path === "SKILL.md");
  const others = state.files.filter((file) => file !== manifest);
  return (
    <>
      {manifest?.text != null && (
        <section aria-label={words.instructions}>
          <h2 className="group-title">{words.instructions}<CopyButton iconOnly small text={manifest.text} /></h2>
          <pre className="subject instructions" tabIndex={0}><code>{manifest.text}</code></pre>
        </section>
      )}
      {others.length > 0 && (
        <section aria-label={words.files}>
          <h2 className="group-title">{words.files} <Badge>{others.length}</Badge></h2>
          {others.map((file) => (
            <details key={file.path} className="file">
              <summary><code>{file.path}</code></summary>
              {file.text === null ? <p className="help">{words.binary}</p> : <pre className="subject" tabIndex={0}><code>{file.text}</code></pre>}
            </details>
          ))}
        </section>
      )}
    </>
  );
}
