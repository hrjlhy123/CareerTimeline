import { BlockList, isIP } from "node:net";

const nonPublicV4 = new BlockList();
for (const [subnet, length] of [
    ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
    ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
    ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
    ["224.0.0.0", 3],
]) {
    nonPublicV4.addSubnet(subnet, length);
}

const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
const nonPublicV6 = new BlockList();
nonPublicV6.addSubnet("2001:db8::", 32, "ipv6");
nonPublicV6.addSubnet("3fff::", 20, "ipv6");

function normalizeIp(value) {
    if (typeof value !== "string" || value.length > 45 || value.includes("%")) return null;
    const version = isIP(value);
    if (version === 4) return value;
    if (version !== 6) return null;

    const address = new URL("http://[" + value + "]").hostname.slice(1, -1);
    if (!address.startsWith("::ffff:")) return address;
    const [high, low] = address.slice(7).split(":").map((group) => Number.parseInt(group, 16));
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

export function isLoopbackAddress(value) {
    const address = normalizeIp(value);
    return address === "::1" || (address?.startsWith("127.") ?? false);
}

export function normalizePublicIp(value) {
    const address = normalizeIp(value);
    if (!address) return null;
    if (isIP(address) === 4) return nonPublicV4.check(address) ? null : address;
    return publicV6.check(address, "ipv6") && !nonPublicV6.check(address, "ipv6") ? address : null;
}

export function getAnalyticsClientIp(req, trustNginx = false) {
    const peer = req.socket.remoteAddress;
    if (trustNginx && isLoopbackAddress(peer)) {
        return normalizePublicIp(req.headers["x-careertimeline-client-ip"]);
    }
    return normalizePublicIp(peer);
}
