import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { ObjectId } from "mongodb";
import { createAnalyticsRouter } from "./analytics-router.js";
import { createContactStore } from "./contact-store.js";
import { isValidContact } from "./contact-validation.js";

test("a contact is one email or phone number", () => {
    for (const contact of [" a.b+work@example.co.uk ", "名字@例子.公司", "+1 (810) 555-0199", "13800138000", "020 1234 5678"]) {
        assert.equal(isValidContact(contact), true, contact);
    }
    for (const contact of [null, {}, 123456789, "", "   ", "no@domain", "a@@b.net", "a..b@c.com", "a@b..com",
        "a@b.com\nc@d.org", "123-456", "+12+3456789", "123 4567 ext", "1".repeat(16), "x".repeat(255) + "@example.org"]) {
        assert.equal(isValidContact(contact), false, String(contact));
    }
});

test("MongoDB contacts use a stable newest-first order and delete one exact record by id", async () => {
    const ip = "1.1.1.1";
    const contact = "example@test.com";
    const submittedAt = new Date("2026-12-12T18:00:00Z");
    const id = new ObjectId();
    const records = {
        async createIndex(keys) {
            assert.deepEqual(keys, { submittedAt: -1, _id: -1 });
        },
        async insertOne(document) {
            assert.deepEqual(document, { ip, contact, submittedAt });
            return { acknowledged: true };
        },
        async countDocuments() { return 21; },
        find(filter, options) {
            assert.deepEqual(filter, {});
            assert.deepEqual(options.sort, { submittedAt: -1, _id: -1 });
            assert.equal(options.skip, 20);
            assert.equal(options.limit, 20);
            return { toArray: async () => [{ _id: id, ip, contact, submittedAt, internal: "private" }] };
        },
        async deleteOne(filter) {
            assert.deepEqual(filter, { _id: id });
            return { deletedCount: 1 };
        },
    };
    const store = createContactStore({ collection(name) {
        assert.equal(name, "analyticsContacts");
        return records;
    } }, { now: () => submittedAt.getTime() });
    await store.ensureIndexes();
    await store.submit(ip, contact);
    assert.deepEqual(await store.list(3), {
        contacts: [{ id: id.toHexString(), ip, contact, submittedAt }],
        total: 21, page: 2, pageSize: 20,
    });
    assert.equal(await store.delete(id.toHexString()), true);
});

const password = "test-contacts";
const ip = "1.1.1.1";

async function startRouter(t, contacts, options = {}) {
    const app = express();
    app.use("/ws/analytics", createAnalyticsRouter({ contacts, password, clientIp: () => ip, ...options }));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const origin = `http://127.0.0.1:${server.address().port}`;
    return (path, payload, headers = {}) => fetch(origin + "/ws/analytics" + path, {
        method: payload === undefined ? "GET" : "POST",
        headers: { origin, "content-type": "application/json", ...headers },
        body: JSON.stringify(payload),
    });
}

test("contacts use the request IP, bypass reporting exclusions and require admin access for reads and deletion", async t => {
    const id = new ObjectId().toHexString();
    const contact = "me@example.com";
    const rows = [];
    const request = await startRouter(t, {
        submit(ip, contact) { rows.push({ id, ip, contact }); },
        list(page) { return { contacts: rows, total: rows.length, page, pageSize: 20 }; },
        delete(target) { return target === id && Boolean(rows.pop()); },
    }, { ownerIps: { list: () => [ip] } });
    const deletion = "/admin/contacts/delete";
    assert.equal((await request("/contacts", { contact: " " })).status, 400);
    assert.equal((await request("/contacts", { contact: { value: contact } })).status, 400);
    assert.equal((await request("/contacts", { contact }, { origin: "https://other.example" })).status, 403);
    assert.equal((await request("/contacts", { contact }, { "content-type": "text/plain" })).status, 415);
    assert.equal((await request("/contacts", { contact: " " + contact, ip: "9.9.9.9" })).status, 204);
    assert.deepEqual(rows, [{ id, ip, contact }]);
    assert.equal((await request("/admin/contacts")).status, 401);
    assert.equal((await request(deletion, { id })).status, 401);
    const login = await request("/admin/login", { password });
    const headers = { cookie: login.headers.get("set-cookie").split(";")[0] };
    const list = await request("/admin/contacts", undefined, headers);
    assert.equal(list.headers.get("cache-control"), "no-store");
    assert.deepEqual(await list.json(), { contacts: rows, total: 1, page: 1, pageSize: 20 });
    assert.equal((await request("/admin/contacts?page=0", undefined, headers)).status, 400);
    assert.equal((await request(deletion, { id }, { ...headers, "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await request(deletion, { id: {} }, headers)).status, 400);
    assert.equal((await request(deletion, { id }, headers)).status, 204);
    assert.equal((await request(deletion, { id }, headers)).status, 404);
    assert.deepEqual(rows, []);
});

test("contact throttling is temporary and storage errors never echo private values", async t => {
    let time = 0;
    let calls = 0;
    const payload = { contact: "+1 810 555 0130" };
    const request = await startRouter(t, {
        submit(ip, contact) {
            calls++;
            throw new Error(ip + " " + contact);
        },
    }, { now: () => time });
    for (let i = 0; i < 5; i++) {
        const res = await request("/contacts", payload);
        assert.equal(res.status, 503);
        const body = await res.text();
        assert(!body.includes(ip) && !body.includes(payload.contact));
    }
    const limited = await request("/contacts", payload);
    assert.equal(limited.status, 429);
    assert.equal(calls, 5);
    time += Number(limited.headers.get("retry-after")) * 1000;
    assert.equal((await request("/contacts", payload)).status, 503);
    assert.equal(calls, 6);
});
