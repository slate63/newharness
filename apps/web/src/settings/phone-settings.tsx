import { AllowedHosts } from "../notices/allowed.tsx";
import { NoticeDevices } from "../notices/devices.tsx";
import { useIsAdministrator } from "../state/server-info.ts";
import "../styles/web.css";
import "../styles/phone.css";

/** What reaches a person who has no page open. */
export function PhoneSettings() {
  const administrator = useIsAdministrator();
  return <><NoticeDevices />{administrator && <AllowedHosts />}</>;
}
