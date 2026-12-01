// One-time migration: recompute blockIndex/previousHash/hash for every stored entry with
// the canonical formula in blockchain.js. Run ONCE on development data written by the old
// routes (reads MONGO_URI from server/.env), then record the new head hash as the anchor.
// It rewrites history, so never run it on a ledger that must stay evidence.
import 'dotenv/config';
import mongoose from 'mongoose';
import Transaction from '../models/Transaction.js';
import { calculateHash } from '../blockchain.js';

await mongoose.connect(process.env.MONGO_URI);
const blocks = await Transaction.find().sort({ blockIndex: 1 });
let prev = '0';
let changed = 0;
for (let i = 0; i < blocks.length; i++) {
  const b = blocks[i];
  b.blockIndex = i + 1;
  b.previousHash = prev;
  const h = calculateHash(b);
  if (b.hash !== h) changed++;
  b.hash = h;
  await b.save();
  prev = h;
}
console.log(`Rebuilt ${blocks.length} entries (${changed} hashes changed). Head hash: ${prev}`);
await mongoose.disconnect();
