/** Where something lies on a disk, whatever name it has inside the container. */
export type MountPlace = { device: string; path: string };
type Mount = MountPlace & { point: string };

/** A space, a tab, a line end and a backslash are written as octal numbers. */
const plain = (field: string): string => field.replace(/\\([0-7]{3})/g, (_all, digits: string) => String.fromCharCode(Number.parseInt(digits, 8)));
/** Reads the format of `/proc/self/mountinfo`. */
const mountsOf = (mountinfo: string): Mount[] => mountinfo.split("\n").flatMap((line) => {
  const [, , device, root, point] = line.split(" ");
  return device && root?.startsWith("/") && point?.startsWith("/") ? [{ device, path: plain(root), point: plain(point) }] : [];
});

/** What of `path` lies below `folder`, beginning with a slash, or empty for the folder itself. Undefined when it lies elsewhere. */
function below(folder: string, path: string): string | undefined {
  if (path === folder) return "";
  const start = folder === "/" ? "" : folder;
  return path.startsWith(`${start}/`) ? path.slice(start.length) : undefined;
}
/** Whether two paths are the same, or one lies in the other. */
export const pathsOverlap = (a: string, b: string): boolean => below(a, b) !== undefined || below(b, a) !== undefined;

/** Where a path really lies: the mount with the longest matching mount point, its device and its root with the rest of the path. */
export function placeOf(path: string, mountinfo: string): MountPlace | undefined {
  let best: Mount | undefined;
  // Of two at one point the later one covers the earlier.
  for (const mount of mountsOf(mountinfo)) if (below(mount.point, path) !== undefined && mount.point.length >= (best?.point.length ?? 0)) best = mount;
  if (!best) return undefined;
  const rest = below(best.point, path) ?? "";
  return { device: best.device, path: best.path === "/" ? rest || "/" : best.path + rest };
}
/** The places of all mounts whose mount point lies below this path. */
export const placesBelow = (path: string, mountinfo: string): MountPlace[] =>
  mountsOf(mountinfo).filter(({ point }) => below(path, point)).map(({ device, path: root }) => ({ device, path: root }));
/** A mount shows the disk and the real path on it, so this finds what comparing names inside the container cannot. */
export const overlaps = (a: MountPlace, b: MountPlace): boolean => a.device === b.device && pathsOverlap(a.path, b.path);
