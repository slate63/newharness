import { lacksCertificate } from "../host.ts";
import { deviceOf, install, installing, isInstalled } from "../state/install.ts";
import { routeAddress } from "../state/route.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Part } from "./part.tsx";

const words = strings.address.phone;

/** How this page gets onto the home screen of the phone or tablet that shows it. A computer is told nothing. */
export function OnThisPhone() {
  const device = deviceOf(navigator.userAgent, navigator.maxTouchPoints);
  if (!device) return null;
  return <Part title={words.title[device.kind]}>{isInstalled() ? <p>{words.installed}</p> : device.system === "apple" ? <p>{words.apple}</p> : lacksCertificate() ? <Shortcut /> : <Install />}</Part>;
}

/** Android installs nothing from an address without https. */
function Shortcut() {
  const administrator = useIsAdministrator();
  return <p>{words.onlySafe} {administrator ? <a href={routeAddress({ screen: "settings", section: "address" })}>{words.set}</a> : words.ask}</p>;
}

/** The button is there only while the browser really offers it. */
function Install() {
  const { offer, done } = useStore(installing);
  if (done) return <p role="status">{words.done}</p>;
  if (!offer) return <p>{words.noOffer}</p>;
  return <><p>{words.learns}</p><div><Button look="primary" onClick={() => void install()}>{words.install}</Button></div></>;
}
