import { Bonjour } from "bonjour-service";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { setTimeout } from "node:timers/promises";

export const discoverServers = async () => {
  const local = new Set(Object.values(networkInterfaces()).flatMap((list) => list?.map((i) => i.address) ?? []));
  const scan = new AbortController();
  const fail = (error: unknown) => scan.abort(error);
  const bonjour = new Bonjour({}, fail);
  try {
    // bonjour-service's callback covers replies, but socket bind failures go to the mDNS emitter.
    bonjour["server"].mdns.on("error", fail);
    const browser = bonjour.find({ type: "homfy" });
    // macOS can drop the initial query while the local network permission prompt is open.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) browser.update();
      await setTimeout(2000, undefined, { signal: scan.signal });
      if (browser.services.length) break;
    }
    browser.stop();
    const servers = new Map<string, string>();
    for (const service of browser.services) {
      // DNS records can be stale or point at an unrelated host. Only offer the responding machine.
      const address = service.referer?.address;
      if (!address || !isIP(address) || !service.port || local.has(address)) continue;
      if (address === "::1" || /^(::ffff:)?127\./.test(address)) continue;
      const bound = service.txt?.address;
      if (bound && bound !== "0.0.0.0" && bound !== "::" && bound !== address) continue;
      const host = address.includes(":") ? `[${address}]` : address;
      servers.set(`${host}:${service.port}`, service.host.replace(/\.local\.?$/i, ""));
    }
    return Array.from(servers, ([address, name]) => ({ name, address }));
  } finally {
    bonjour.destroy();
  }
};
