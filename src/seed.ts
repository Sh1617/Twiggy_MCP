import { getDb, seedIfEmpty } from './db.js';

const db = getDb();
const counts = seedIfEmpty(db, true);
console.log(`Seeded ${counts.restaurants} restaurants and ${counts.dishes} dishes.`);
