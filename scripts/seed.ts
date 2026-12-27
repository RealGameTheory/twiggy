/** Creates the schema and loads the dataset. Safe to run again: it never duplicates rows. */
import { getDb } from "../lib/db/client";

const db = await getDb();
const [r] = await db.query<{ n: string }>("SELECT count(*) AS n FROM restaurants");
const [d] = await db.query<{ n: string }>("SELECT count(*) AS n FROM dishes");
console.log(`Database ready on ${db.engine}: ${r.n} restaurants, ${d.n} dishes.`);
process.exit(0);
