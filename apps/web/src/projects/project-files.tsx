import type { Project, ProjectFile } from "@newharness/protocol";
import { useState } from "react";
import { pickFiles, saveTicket, useHostBlock } from "../host.ts";
import { uploadProjectFile } from "../protocol-client.ts";
import { attempt, call, explain } from "../state/calls.ts";
import { loadProjects } from "../state/projects.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Part } from "../settings/part.tsx";
import { Button, IconButton } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { DropTarget } from "../ui/drop-target.tsx";
import { formatBytes, formatTokens, formatWhen } from "../ui/format.ts";
import { Badge } from "../ui/parts.tsx";

const words = strings.projects;
type Sending = { key: number; name: string; share: number };
let nextKey = 1;

export function ProjectFiles({ project }: { project: Project }) {
  const [sending, setSending] = useState<Sending[]>([]);
  const [removing, setRemoving] = useState<ProjectFile | null>(null);
  const noPicking = useHostBlock("pick-file");
  const noSaving = useHostBlock("save-file");

  const add = async (files: File[]): Promise<void> => {
    // One after another: each file is read and indexed on the server, and many at once would only wait there.
    const queue = files.map((file) => ({ file, key: nextKey++ }));
    setSending((all) => [...all, ...queue.map(({ file, key }) => ({ key, name: file.name, share: 0 }))]);
    for (const { file, key } of queue) {
      try {
        await uploadProjectFile(project.id, file, (share) => setSending((all) => all.map((each) => (each.key === key ? { ...each, share } : each))));
        await attempt(loadProjects);
      } catch (error) {
        showToast("error", words.uploadFailed(file.name, explain(error)));
      }
      setSending((all) => all.filter((each) => each.key !== key));
    }
  };
  const remove = async (file: ProjectFile): Promise<void> => {
    await attempt(async () => {
      await call("projects.removeFile", { id: project.id, fileId: file.id });
      await loadProjects();
    });
    setRemoving(null);
  };
  return (
    <DropTarget className="drop-box" blocked={noPicking} label={words.dropFiles} onFiles={(files) => void add(files)}>
      <Part title={words.files} help={words.filesHelp} action={<Button small icon="plus" needsServer blocked={noPicking} onClick={() => void pickFiles().then(add)}>{words.addFiles}</Button>}>
        {project.files.length === 0 && sending.length === 0 && <p className="empty">{words.noFiles}</p>}
        <ul className="rows">
          {project.files.map((file) => (
            <li key={file.id} className="row-card">
              <div className="row-main">
                <p className="download-name">{file.name} {file.state === "unreadable" && <Badge tone="warn">{words.unreadable}</Badge>}</p>
                <p className="facts"><span>{formatBytes(file.bytes)}</span>{file.state === "ready" && <span>{words.fileTokens(formatTokens(file.tokens))}</span>}<span>{formatWhen(file.addedAt)}</span></p>
                {file.problem && <p className="help">{file.problem}</p>}
              </div>
              <div className="row-actions">
                <IconButton small icon="down" label={words.download(file.name)} needsServer blocked={noSaving} onClick={() => void attempt(async () => saveTicket((await call("projects.downloadFile", { id: project.id, fileId: file.id })).ticket))} />
                <IconButton small icon="close" label={words.removeFile(file.name)} needsServer onClick={() => setRemoving(file)} />
              </div>
            </li>
          ))}
          {sending.map(({ key, name, share }) => (
            <li key={key} className="row-card"><div className="row-main"><p className="download-name">{name}</p><progress value={share} aria-label={name} /><p className="help">{strings.attachments.progress(Math.round(share * 100))}</p></div></li>
          ))}
        </ul>
        {removing && <ConfirmDialog danger title={words.removeFileTitle} text={words.removeFileText(removing.name)} action={strings.remove} onClose={() => setRemoving(null)} onConfirm={() => void remove(removing)} />}
      </Part>
    </DropTarget>
  );
}
