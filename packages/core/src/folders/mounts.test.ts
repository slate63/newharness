import { describe, expect, it } from "vitest";
import { type MountPlace, overlaps, placeOf, placesBelow } from "./mounts.ts";

/** The part of `/proc/self/mountinfo` that says what lies where: device, folder on that device, and the path it is seen at. */
const table = (...mounts: [device: string, root: string, point: string][]) =>
  mounts.map(([device, root, point], index) => `${40 + index} 30 ${device} ${root} ${point} rw,relatime shared:${index} - btrfs /dev/md2 rw,space_cache\n`).join("");
const image: [string, string, string] = ["0:40", "/", "/"];
const place = (path: string, mountinfo: string) => placeOf(path, mountinfo) as MountPlace;

describe("where a folder really lies", () => {
  const nas = table(image, ["8:3", "/volume1/docker", "/offered/docker"], ["8:3", "/volume1/docker/nh/data", "/data"]);

  it("is found behind a mount, so that one folder below another is noticed under any name", () => {
    expect(place("/offered/docker", nas)).toEqual({ device: "8:3", path: "/volume1/docker" });
    expect(place("/data/keys/a", nas)).toEqual({ device: "8:3", path: "/volume1/docker/nh/data/keys/a" });
    expect(overlaps(place("/offered/docker", nas), place("/data", nas))).toBe(true);
    expect(overlaps(place("/data", nas), place("/offered/docker", nas))).toBe(true);
    expect(overlaps(place("/data", nas), place("/data", nas))).toBe(true);
  });

  it("is another place on another disk, and beside a folder whose name only begins the same", () => {
    expect(overlaps({ device: "8:3", path: "/volume1/docker" }, { device: "8:4", path: "/volume1/docker/nh/data" })).toBe(false);
    expect(overlaps({ device: "8:3", path: "/volume1/doc" }, { device: "8:3", path: "/volume1/docker" })).toBe(false);
    expect(overlaps({ device: "8:3", path: "/" }, { device: "8:3", path: "/volume1" })).toBe(true);
  });

  it("is read also when a name holds a space or a backslash", () => {
    const spaced = table(image, ["8:3", "/volume1/my\\040papers", "/offered/my\\040papers"], ["8:3", "/a\\134b", "/offered/c\\011d"]);
    expect(place("/offered/my papers/x", spaced)).toEqual({ device: "8:3", path: "/volume1/my papers/x" });
    expect(place("/offered/c\td", spaced)).toEqual({ device: "8:3", path: "/a\\b" });
  });

  it("goes by the closest mount, and of two at one point by the later one", () => {
    const layered = table(image, ["8:3", "/", "/offered/all"], ["8:5", "/old", "/offered/all/in"], ["8:6", "/new", "/offered/all/in"]);
    expect(place("/offered/all/in/x", layered)).toEqual({ device: "8:6", path: "/new/x" });
    expect(place("/offered/all/inner", layered)).toEqual({ device: "8:3", path: "/inner" });
    expect(place("/etc", layered)).toEqual({ device: "0:40", path: "/etc" });
    expect(placeOf("/data", "")).toBeUndefined();
    expect(placeOf("/data", "nothing of use\n")).toBeUndefined();
  });

  it("includes what is mounted further down", () => {
    const nested = table(image, ["8:3", "/volume1", "/offered/all"], ["0:52", "/nh", "/offered/all/docker"], ["8:9", "/", "/offered/allow"], ["0:52", "/nh", "/data"]);
    expect(placesBelow("/offered/all", nested)).toEqual([{ device: "0:52", path: "/nh" }]);
    expect(placesBelow("/data", nested)).toEqual([]);
    expect(overlaps(place("/offered/all", nested), place("/data", nested))).toBe(false);
  });
});
