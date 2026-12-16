import { Bonjour } from "bonjour-service";
import { unwatchFile, watchFile } from "node:fs";
import type { AddressInfo } from "node:net";
import { hostname } from "node:os";
import { usersPath, type Auth } from "../core/users.js";

const warn = (error: unknown) => console.warn("Could not advertise Homfy on the local network:", error);

export const advertiseServer = ({ address, port }: AddressInfo, baseDir: string, auth: Auth) => {
  if (address === "::1" || /^(::ffff:)?127\./.test(address)) return;

  let publisher: Bonjour | undefined;
  const withdraw = () => {
    const current = publisher;
    publisher = undefined;
    if (current) return new Promise<void>((resolve) => current.unpublishAll(() => current.destroy(resolve)));
  };

  let enabled: boolean | undefined;
  const update = () => {
    try {
      const next = auth.enabled();
      if (next === enabled) return;
      enabled = next;
      if (!enabled) {
        void withdraw();
        console.warn(
          "No users are configured, so Homfy only works on this machine. Add one with: homfy user add <name> --admin",
        );
      } else {
        publisher = new Bonjour({}, warn);
        // bonjour-service's callback covers replies, but socket bind failures go to the mDNS emitter.
        publisher["server"].mdns.on("error", warn);
        publisher.publish({ name: `${hostname().split(".")[0]}:${port}`, type: "homfy", port, txt: { address } });
      }
    } catch (error) {
      enabled = undefined;
      void withdraw();
      warn(error);
    }
  };

  // The CLI can add the first user or remove the last one without a server restart.
  const path = usersPath(baseDir);
  watchFile(path, { interval: 1000 }, update);
  update();
  return () => {
    unwatchFile(path, update);
    return withdraw();
  };
};
