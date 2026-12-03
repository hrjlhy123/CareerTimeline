import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Reader } from "mmdb-lib";

export const defaultGeoIpPath = fileURLToPath(new URL("../.analytics/dbip-city-lite.mmdb", import.meta.url));

export async function loadAnalyticsGeoIp(filename = defaultGeoIpPath) {
    const reader = new Reader(await readFile(filename));
    if (!/city/i.test(reader.metadata.databaseType)) throw new Error("Expected a GeoIP City database");

    return (ip) => {
        const record = reader.get(ip);
        if (!record) return null;
        const countryCode = record.country?.iso_code ?? null;
        const location = {
            city: record.city?.names?.en ?? null,
            country: record.country?.names?.en ?? countryCode,
            countryCode,
        };
        const { latitude, longitude } = record.location ?? {};
        if (Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
            Number.isFinite(longitude) && Math.abs(longitude) <= 180) {
            location.latitude = Math.round(latitude * 100) / 100;
            location.longitude = Math.round(longitude * 100) / 100;
        }
        return location.country || location.city || location.latitude !== undefined ? location : null;
    };
}
