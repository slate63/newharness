import { useState, type DragEvent, type ReactNode } from "react";

/** An area that takes dropped files. While files hover over it, it says what will happen or why it cannot. */
export function DropTarget({ className, blocked, label, onFiles, children }: { className: string; blocked: string | null; label: string; onFiles: (files: File[]) => void; children: ReactNode }) {
  const [over, setOver] = useState(false);
  const carriesFiles = (event: DragEvent): boolean => event.dataTransfer.types.includes("Files");
  return (
    <div
      className={className}
      onDragOver={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = blocked ? "none" : "copy";
        setOver(true);
      }}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setOver(false)}
      onDrop={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        setOver(false);
        if (!blocked) onFiles([...event.dataTransfer.files]);
      }}
    >
      {children}
      {over && <div className="drop-note">{blocked ?? label}</div>}
    </div>
  );
}
