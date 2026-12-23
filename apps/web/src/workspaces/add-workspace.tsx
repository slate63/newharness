import type { Workspace } from "@newharness/protocol";
import { useState } from "react";
import { useStillHere } from "../ui/still-here.ts";
import { pickFiles, useHostBlock } from "../host.ts";
import { uploadWorkspace } from "../protocol-client.ts";
import { zipFolder } from "../skills/files.ts";
import { belongsInWorkspace, mostZipBytes, mostZipFiles } from "../skills/zip.ts";
import { attempt, call, explain } from "../state/calls.ts";
import { go } from "../state/route.ts";
import { serverInfo } from "../state/server-info.ts";
import { showToast } from "../state/toasts.ts";
import { putWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { Switch, TextField } from "../ui/field.tsx";
import { ActionButton } from "../ui/parts.tsx";
import { nameFromUrl } from "./names.ts";

const words = strings.workspaces;
type Way = keyof typeof words.ways;
const ways = Object.keys(words.ways) as Way[];
type FormProps = { onClose: () => void; onMade: (workspace: Workspace) => void };

/** The new workspace is opened, unless `onMade` takes it. */
export function AddWorkspaceDialog({ onClose, onMade }: { onClose: () => void; onMade?: (workspace: Workspace) => void }) {
  // Cloning needs the command sandbox.
  const [way, setWay] = useState<Way>(() => (serverInfo.get().info?.sandbox.available === false ? "upload" : "clone"));
  const isHere = useStillHere();
  const made = (workspace: Workspace): void => {
    putWorkspace(workspace);
    // Whoever cancelled while it was being made has gone on to something else.
    if (!isHere()) return;
    onClose();
    if (onMade) onMade(workspace);
    else go({ screen: "workspaces", id: workspace.id });
  };
  const Form = { clone: CloneForm, upload: UploadForm, scratch: ScratchForm }[way];
  return (
    <Dialog title={words.add} onClose={onClose}>
      <div className="segments" role="group" aria-label={words.waysLabel}>{ways.map((each) => <Button key={each} small aria-pressed={each === way} onClick={() => setWay(each)}>{words.ways[each]}</Button>)}</div>
      <Form onClose={onClose} onMade={made} />
    </Dialog>
  );
}

function CloneForm({ onClose, onMade }: FormProps) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("");
  const [credential, setCredential] = useState<Credential | null>(null);
  const [busy, setBusy] = useState(false);
  const isWeb = /^https?:\/\/[^/]+\/.+/.test(url.trim());
  const title = name.trim() || nameFromUrl(url);
  const reason = busy ? words.cloning : !url.trim() ? strings.passwords.required : !isWeb ? words.badUrl : credential && (!credential.username || !credential.password) ? strings.passwords.required : null;
  const clone = async (): Promise<void> => {
    setBusy(true);
    const made = await attempt(() => call("workspaces.create", { kind: "clone", name: title, url: url.trim(), ...(branch.trim() && { branch: branch.trim() }), ...(credential && { credential }) }));
    setBusy(false);
    if (made) onMade(made);
  };
  return (
    <form onSubmit={(event) => { event.preventDefault(); if (!reason) void clone(); }}>
      <TextField label={words.url} type="url" value={url} onChange={setUrl} help={words.urlHelp} spellCheck={false} autoComplete="off" maxLength={2000} problem={url.length > 10 && !isWeb ? words.badUrl : null} />
      <TextField label={words.name} value={name} onChange={setName} placeholder={nameFromUrl(url)} maxLength={120} />
      <TextField label={words.branch} value={branch} onChange={setBranch} help={words.branchHelp} spellCheck={false} autoComplete="off" maxLength={200} />
      <Switch label={words.private} help={strings.pulls.cloneHelp} needsServer={false} checked={credential !== null} onChange={(on) => setCredential(on ? { username: "", password: "" } : null)} />
      {credential && <CredentialFields value={credential} onChange={setCredential} />}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <Button type="submit" look="primary" needsServer blocked={reason}>{busy ? words.cloning : words.clone}</Button>
      </div>
    </form>
  );
}

export type Credential = { username: string; password: string };
export function CredentialFields({ value, onChange }: { value: Credential; onChange: (value: Credential) => void }) {
  return (
    <>
      <TextField label={words.username} value={value.username} onChange={(username) => onChange({ ...value, username })} autoComplete="off" spellCheck={false} autoCapitalize="none" maxLength={200} />
      <TextField label={words.token} type="password" value={value.password} onChange={(password) => onChange({ ...value, password })} autoComplete="off" help={words.tokenHelp} maxLength={2000} />
    </>
  );
}

function UploadForm({ onClose, onMade }: FormProps) {
  const [progress, setProgress] = useState<{ name: string; share: number | null } | null>(null);
  const noFolder = useHostBlock("pick-folder");
  const noFile = useHostBlock("pick-file");
  const send = async (file: File): Promise<void> => {
    setProgress({ name: file.name, share: 0 });
    const { leftOut, ...workspace } = await uploadWorkspace(file, (share) => setProgress({ name: file.name, share }));
    if (leftOut) showToast("info", words.leftOut(leftOut));
    onMade(workspace);
  };
  const run = async (work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (error) {
      showToast("error", explain(error));
    }
    setProgress(null);
  };
  const folder = (): Promise<void> => run(async () => {
    const picked = (await pickFiles({ folder: true })).filter((file) => belongsInWorkspace(file.webkitRelativePath || file.name));
    if (picked.length === 0) return;
    if (picked.length > mostZipFiles || picked.reduce((sum, file) => sum + file.size, 0) > mostZipBytes) return showToast("error", words.tooLarge);
    setProgress({ name: words.packing, share: null });
    await send(await zipFolder(picked, belongsInWorkspace));
  });
  const archive = (): Promise<void> => run(async () => {
    const [file] = await pickFiles({ accept: ".zip,.tar,.tar.gz,.tgz,application/zip,application/x-tar,application/gzip" });
    if (file) await send(file);
  });
  const blocked = progress ? strings.attachments.uploading : null;
  return (
    <>
      <p className="help">{words.uploadHelp}</p>
      <div className="card-actions">
        <Button icon="folder" needsServer blocked={blocked ?? noFolder} onClick={() => void folder()}>{words.uploadFolder}</Button>
        <Button icon="up" needsServer blocked={blocked ?? noFile} onClick={() => void archive()}>{words.uploadArchive}</Button>
      </div>
      {progress && <div role="status"><p className="download-name">{progress.name}</p><progress value={progress.share ?? undefined} aria-label={progress.name} />{progress.share !== null && <p className="help">{strings.attachments.progress(Math.round(progress.share * 100))}</p>}</div>}
      <div className="dialog-actions"><Button onClick={onClose}>{strings.cancel}</Button></div>
    </>
  );
}

function ScratchForm({ onClose, onMade }: FormProps) {
  const [name, setName] = useState("");
  const create = (): Promise<unknown> => attempt(async () => onMade(await call("workspaces.create", { kind: "scratch", name: name.trim() })));
  return (
    <form onSubmit={(event) => { event.preventDefault(); if (name.trim()) void create(); }}>
      <TextField label={words.name} value={name} onChange={setName} maxLength={120} autoFocus />
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" blocked={name.trim() ? null : strings.passwords.required} action={create}>{words.create}</ActionButton>
      </div>
    </form>
  );
}
