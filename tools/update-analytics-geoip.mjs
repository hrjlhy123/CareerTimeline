import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, utimes } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { dirname } from "node:path";
import { defaultGeoIpPath, loadAnalyticsGeoIp } from "./analytics-geoip.js";

const now = new Date();
const currentMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
const existing = await stat(defaultGeoIpPath).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
});

if (existing?.mtime >= currentMonth && existing.size > 0) {
    console.log("IP geolocation database is current.");
} else {
    await mkdir(dirname(defaultGeoIpPath), { recursive: true });
    const temporary = defaultGeoIpPath + "." + process.pid + ".tmp";
    try {
        for (const month of [currentMonth, previousMonth]) {
            const tag = month.toISOString().slice(0, 7);
            const url = "https://download.db-ip.com/free/dbip-city-lite-" + tag + ".mmdb.gz";
            const response = await fetch(url, { signal: AbortSignal.timeout(45_000) });
            if (response.status === 404 && month === currentMonth) {
                await response.body?.cancel();
                if (existing?.mtime >= previousMonth && existing.size > 0) {
                    console.log("Keeping the previous month's IP geolocation database.");
                    break;
                }
                continue;
            }
            if (!response.ok || !response.body) throw new Error("GeoIP download returned HTTP " + response.status);
            await pipeline(Readable.fromWeb(response.body), createGunzip(), createWriteStream(temporary, {
                flags: "wx",
                mode: 0o600,
            }));
            await loadAnalyticsGeoIp(temporary);
            await utimes(temporary, month, month);
            await rename(temporary, defaultGeoIpPath);
            console.log("Installed DB-IP City Lite " + tag + ".");
            break;
        }
    } finally {
        await rm(temporary, { force: true });
    }
}
