import type { Picture } from "@newharness/protocol";
import { useState } from "react";
import { strings } from "../strings.ts";
import { Dialog } from "../ui/dialog.tsx";
import { Drawn, MotionButton } from "./picture.tsx";

/** A drawing has no points of its own, so it can be as large as there is room. */
const drawing = 1600;

/** The picture as large as the window allows, and not larger than it is. */
export function LargePicture({ src, name, picture, still: begins, onClose }: { src: string; name: string; picture: Picture | null; still: boolean; onClose: () => void }) {
  const [still, setStill] = useState(begins);
  const [failed, setFailed] = useState(false);
  const { width, height, mediaType, moving } = picture ?? { width: 800, height: 600, mediaType: "", moving: false };
  const ratio = width / height;
  const own = mediaType === "image/svg+xml" ? Math.max(width, drawing) : width;
  return (
    <Dialog title={name} onClose={onClose}>
      <div className="picture-large">
        {failed ? <p className="help">{strings.pictures.notShown}</p>
          : <Drawn src={src} name={name} still={moving && still} onFailed={() => setFailed(true)} style={{ width: `min(${own}px, 100vw - 4.75rem, (100dvh - ${moving ? 10.5 : 8}rem) * ${ratio})`, aspectRatio: `${width} / ${height}` }} />}
        {moving && !failed && <MotionButton name={name} still={still} onChange={setStill} />}
      </div>
    </Dialog>
  );
}
