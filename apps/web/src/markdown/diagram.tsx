import { useEffect, useRef, useState } from "react";
import { strings } from "../strings.ts";
import { useDark } from "../ui/theme.ts";
import { drawDiagram } from "./draw-diagram.ts";

/** Draws one finished diagram. Calls `onProblem` when it cannot, so the source is shown. */
export function Diagram({ source, onProblem }: { source: string; onProblem: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [isDrawing, setDrawing] = useState(true);
  const dark = useDark();
  useEffect(() => {
    let wanted = true;
    drawDiagram(source, dark).then(
      (drawing) => {
        if (!wanted) return;
        box.current?.replaceChildren(drawing);
        setDrawing(false);
      },
      (error: unknown) => {
        console.info("Diagram not drawn", error);
        if (wanted) onProblem();
      },
    );
    return () => {
      wanted = false;
    };
  }, [source, dark, onProblem]);
  return (
    <>
      {isDrawing && <p className="diagram-wait">{strings.code.drawing}</p>}
      <div ref={box} className="diagram" role="img" aria-label={strings.code.diagram} />
    </>
  );
}
