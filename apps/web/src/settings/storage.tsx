import type { Result } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { saveTicket, useHostBlock } from "../host.ts";
import { attempt, call } from "../state/calls.ts";
import { serverInfo, useIsAdministrator } from "../state/server-info.ts";
import { start } from "../state/session.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { formatBytes } from "../ui/format.ts";
import { ActionButton, Loading } from "../ui/parts.tsx";
import { Part } from "./part.tsx";

const words = strings.account;
const storage = strings.storage;

/** What a person has on the server, how to take it away, and for administrators how to keep it safe. */
export function StorageSettings() {
  const user = useStore(serverInfo, (state) => state.info?.user);
  const administrator = useIsAdministrator();
  if (!user) return <Loading />;
  return (
    <>
      <Used />
      <DataPart username={user.username} />
      {administrator && (
        <>
          <Part title={storage.disk}><p>{storage.diskText}</p></Part>
          <Part title={storage.backup}>
            <ol className="steps">
              <li>{storage.backupStop}<pre className="subject" tabIndex={0}><code>docker compose stop</code></pre></li>
              <li>{storage.backupCopy}</li>
              <li>{storage.backupStart}<pre className="subject" tabIndex={0}><code>docker compose start</code></pre></li>
            </ol>
            <p>{storage.backupKeys}</p>
          </Part>
        </>
      )}
    </>
  );
}

type Taken = Result<"account.storage">;

function Used() {
  const [taken, setTaken] = useState<Taken | null>(null);
  useEffect(() => void attempt(async () => setTaken(await call("account.storage", {}))), []);
  const clear = (): Promise<unknown> => attempt(async () => {
    await call("account.clearCaches", {});
    showToast("info", storage.cachesCleared);
    // The server counts files only now and then, so asking again at once could still count what is gone.
    setTaken((before) => before && { ...before, bytes: before.bytes - before.cacheBytes, cacheBytes: 0 });
  });
  return (
    <>
      <Part title={storage.yours} help={storage.yoursHelp}>{taken && <p>{storage.used(formatBytes(Math.max(0, taken.bytes - taken.cacheBytes)), formatBytes(taken.mostBytes))}</p>}</Part>
      {taken && (
        <Part title={storage.caches} help={storage.cachesHelp}>
          <p>{taken.cacheBytes > 0 ? storage.cachesUsed(formatBytes(taken.cacheBytes)) : storage.cachesNone}</p>
          {taken.cacheBytes > 0 && <ActionButton action={clear}>{storage.cachesClear}</ActionButton>}
        </Part>
      )}
    </>
  );
}

function DataPart({ username }: { username: string }) {
  const [asking, setAsking] = useState(false);
  const noSaving = useHostBlock("save-file");
  const save = (): Promise<unknown> => attempt(async () => { saveTicket((await call("account.export", {})).ticket); showToast("info", words.exportStarted); });
  return (
    <>
      <Part title={words.export} help={words.exportHelp}><ActionButton icon="down" blocked={noSaving} action={save}>{words.exportAction}</ActionButton></Part>
      <Part title={words.delete} help={words.deleteHelp}><Button look="danger" needsServer onClick={() => setAsking(true)}>{words.deleteAction}</Button></Part>
      {asking && <DeleteEverything username={username} onClose={() => setAsking(false)} />}
    </>
  );
}

function DeleteEverything({ username, onClose }: { username: string; onClose: () => void }) {
  const [typed, setTyped] = useState("");
  const remove = (): Promise<unknown> =>
    attempt(async () => {
      await call("account.deleteEverything", { username: typed });
      onClose();
      // Whatever is left of the account decides what comes next, so ask again from the beginning.
      await start();
    });
  return (
    <Dialog title={words.deleteTitle} onClose={onClose}>
      <p>{words.deleteHelp}</p>
      <TextField label={words.deleteConfirm(username)} value={typed} onChange={setTyped} autoComplete="off" spellCheck={false} />
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="danger" blocked={typed === username ? null : words.deleteMismatch} action={remove}>{words.deleteAction}</ActionButton>
      </div>
    </Dialog>
  );
}
