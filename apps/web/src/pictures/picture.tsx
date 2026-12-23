import { type Picture, pictureLimits } from "@newharness/protocol";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { pictureAddress, type PictureOf } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { Button, useServerBlock } from "../ui/button.tsx";
import { formatNumber } from "../ui/format.ts";
import { LargePicture } from "./large-picture.tsx";
import "../styles/pictures.css";

const words = strings.pictures;
/** Below this height a picture is a small square without words or buttons beside it, and never moves. */
const smallest = 60;
const tooLarge = (picture: Pick<Picture, "width" | "height"> | null, bytes: number): boolean => bytes > pictureLimits.bytes || (picture !== null && picture.width * picture.height > pictureLimits.points);

/**
 * A picture of the server, at most `height` pixels high, that opens large. Its place is as large as it will be before it arrives. `picture` is null
 * when nothing is known of it yet. `version` changes when the file may have. Without `canDownload` nothing beside it names the file or gives it out. `instead` stands for a small one that cannot be shown.
 */
export function PictureView({ of, name, picture, height, bytes = 0, version = "", canDownload = true, instead = null }: {
  of: PictureOf; name: string; picture: Picture | null; height: number; bytes?: number; version?: string; canDownload?: boolean; instead?: ReactNode;
}) {
  const say = (problem: string): ReactNode => height < smallest ? instead : <p className="help picture-none">{!canDownload && <><strong><bdi>{name}</bdi></strong> </>}{problem}{canDownload && ` ${words.downloadIt}`}</p>;
  if (tooLarge(picture, bytes)) return say(picture ? words.tooLarge(formatNumber(picture.width), formatNumber(picture.height)) : words.notShown);
  // Without the version a page that shows the picture already would not ask for the new one.
  const src = pictureAddress(of) + (version && `&v=${encodeURIComponent(version)}`);
  return <Shown key={src} src={src} name={name} picture={picture} height={height} otherwise={say(words.notShown)} />;
}

/** A small picture of a file that is still on this device. Nothing stands there until it is known to be one. */
export function LocalPicture({ file, name, picture }: { file: File; name: string; picture: Picture | null }) {
  const [found, setFound] = useState<{ src: string; picture: Picture } | null>(null);
  const mayBe = (picture !== null || file.type.startsWith("image/")) && !tooLarge(picture, file.size);
  useEffect(() => {
    if (!mayBe) return undefined;
    const src = URL.createObjectURL(file);
    const probe = new Image();
    probe.onload = () => {
      // Only the server looks into the file for whether it moves.
      const size = { mediaType: file.type, width: probe.naturalWidth || 300, height: probe.naturalHeight || 150, moving: file.type === "image/gif" };
      if (tooLarge(size, 0)) URL.revokeObjectURL(src);
      else setFound({ src, picture: size });
    };
    probe.onerror = () => URL.revokeObjectURL(src);
    probe.src = src;
    return () => { probe.onload = probe.onerror = null; setFound(null); URL.revokeObjectURL(src); };
  }, [file, mayBe]);
  return found && <Shown src={found.src} name={name} picture={picture ?? found.picture} height={40} otherwise={null} />;
}

function Shown({ src, name, picture, height, otherwise }: { src: string; name: string; picture: Picture | null; height: number; otherwise: ReactNode }) {
  const [failed, setFailed] = useState(false);
  const [isLarge, setLarge] = useState(false);
  const [still, setStill] = useState(wantsLessMotion);
  const away = useServerBlock();
  const [wasAway, setWasAway] = useState(away);
  if (away !== wasAway) {
    setWasAway(away);
    // What did not arrive while the server was away is asked for again.
    if (away === null) setFailed(false);
  }
  if (failed) return otherwise;
  const isSmall = height < smallest;
  const moves = picture?.moving ?? false;
  const [wide, high] = picture ? [picture.width, picture.height] : [4 * height, 3 * height];
  const width = Math.min(picture ? wide : Infinity, (height * wide) / high);
  const style: CSSProperties = isSmall ? { width: height, height } : { width, aspectRatio: `${wide} / ${high}` };
  return (
    <>
      <button type="button" className={isSmall ? "picture-open picture-small" : "picture-open"} title={words.openLarge} onClick={(event) => {
        // Safari does not do this by itself, and the focus is to come back here.
        event.currentTarget.focus();
        setLarge(true);
      }}>
        <Drawn src={src} name={name} style={style} still={moves && (isSmall || still)} lazy onFailed={() => setFailed(true)} />
      </button>
      {moves && !isSmall && <MotionButton name={name} still={still} onChange={setStill} />}
      {isLarge && <LargePicture src={src} name={name} picture={picture} still={still} onClose={() => setLarge(false)} />}
    </>
  );
}

export const wantsLessMotion = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function MotionButton({ name, still, onChange }: { name: string; still: boolean; onChange: (still: boolean) => void }) {
  const said = still ? words.play : words.stop;
  return <Button small className="picture-motion" aria-label={strings.files.of(said, name)} onClick={() => onChange(!still)}>{said}</Button>;
}

/** Only ever an `<img>`: a drawing in one runs no script and loads nothing. `still`: one frame of it lies on top. */
export function Drawn({ src, name, style, still, lazy = false, onFailed }: { src: string; name: string; style: CSSProperties; still: boolean; lazy?: boolean; onFailed: () => void }) {
  const image = useRef<HTMLImageElement>(null);
  const frame = useRef<HTMLCanvasElement>(null);
  const [loaded, setLoaded] = useState(false);
  useLayoutEffect(() => { if (still && loaded && image.current && frame.current) keepFrame(image.current, frame.current); }, [still, loaded]);
  return (
    <span className={still ? "picture picture-still" : "picture"} style={style}>
      <img ref={image} src={src} alt={name} loading={lazy ? "lazy" : "eager"} decoding="async" draggable={false} onLoad={() => setLoaded(true)} onError={onFailed} />
      {still && <canvas ref={frame} aria-hidden="true" />}
    </span>
  );
}

/** No larger than it is seen, on a sharp screen too. */
function keepFrame(image: HTMLImageElement, frame: HTMLCanvasElement): void {
  const [width, height] = [image.naturalWidth || 300, image.naturalHeight || 150];
  const share = Math.min(1, (2 * devicePixelRatio * Math.max(image.clientWidth, image.clientHeight)) / Math.min(width, height));
  frame.width = Math.max(1, Math.round(width * share));
  frame.height = Math.max(1, Math.round(height * share));
  frame.getContext("2d")?.drawImage(image, 0, 0, frame.width, frame.height);
}
