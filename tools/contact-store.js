import { ObjectId } from "mongodb";

const PAGE_SIZE = 20;
const ORDER = { submittedAt: -1, _id: -1 };
const QUERY_TIMEOUT = 3000;

export function createContactStore(db, { now = Date.now } = {}) {
    const submissions = db.collection("analyticsContacts");

    return {
        ensureIndexes() {
            return submissions.createIndex(ORDER);
        },

        async submit(ip, contact) {
            const result = await submissions.insertOne({ ip, contact, submittedAt: new Date(now()) });
            if (!result.acknowledged) throw new Error("Contact submission was not acknowledged.");
        },

        async list(requestedPage = 1) {
            const total = await submissions.countDocuments({}, { maxTimeMS: QUERY_TIMEOUT });
            const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / PAGE_SIZE)));
            const rows = await submissions.find({}, {
                sort: ORDER,
                skip: (page - 1) * PAGE_SIZE,
                limit: PAGE_SIZE,
                maxTimeMS: QUERY_TIMEOUT,
            }).toArray();
            const contacts = rows.map(({ _id, ip, contact, submittedAt }) =>
                ({ id: _id.toHexString(), ip, contact, submittedAt }));
            return { contacts, total, page, pageSize: PAGE_SIZE };
        },

        async delete(id) {
            const result = await submissions.deleteOne({ _id: ObjectId.createFromHexString(id) });
            return result.deletedCount === 1;
        },
    };
}
