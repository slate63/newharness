import { AllowedHosts } from "../notices/allowed.tsx";
import { NoticeDevices } from "../notices/devices.tsx";
import { OnThisPhone } from "./on-this-phone.tsx";
import { useIsAdministrator } from "../state/server-info.ts";
import "../styles/web.css";
import "../styles/phone.css";

/** The app on this phone, and what reaches a person who has no page open. */
export function PhoneSettings() {
  const administrator = useIsAdministrator();
  return <><OnThisPhone /><NoticeDevices />{administrator && <AllowedHosts />}</>;
}
