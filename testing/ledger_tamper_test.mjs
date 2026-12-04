#!/usr/bin/env node
/**
 * Tamper-detection and performance test for the hash-linked transaction ledger.
 *
 * The hash function and the verification logic below are copied from
 * server/blockchain.js (calculateHash / verifyBlockchain), operating on an
 * in-memory array instead of MongoDB so that the experiment is repeatable
 * without a database. Only node:crypto is used (Node 18+).
 *
 * USAGE
 *   node ledger_tamper_test.mjs                        # defaults
 *   node ledger_tamper_test.mjs --n 1000 --trials 500 --sizes 1000,10000,100000 --seed 42 --out results
 *
 * OUTPUT (in --out): tamper_results.json, tamper_table.md, tamper_table.tex,
 *                    performance_table.md, performance_table.tex
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

// ---------------------------------------------------------------- args
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const N = parseInt(arg('n', '1000'), 10);
const TRIALS = parseInt(arg('trials', '500'), 10);
const SEED = parseInt(arg('seed', '42'), 10);
const SIZES = arg('sizes', '1000,10000,100000').split(',').map(Number);
const OUT = arg('out', 'results');
fs.mkdirSync(OUT, { recursive: true });

// -------------------------------------------- ledger logic (as in server)
const GENESIS_HASH = '0';
function calculateHash(b) {
  const data = JSON.stringify({
    blockIndex: b.blockIndex, timestamp: b.timestamp, productId: b.productId,
    productName: b.productName, quantityDelta: b.quantityDelta, reason: b.reason,
    updatedBy: b.updatedBy, previousHash: b.previousHash,
  });
  return crypto.createHash('sha256').update(data).digest('hex');
}
/** Same checks, in the same order, as verifyBlockchain(); blocks must be sorted by blockIndex. */
function verify(blocks) {
  if (blocks.length === 0) return { valid: true, totalBlocks: 0 };
  for (let i = 0; i < blocks.length; i++) {
    const c = blocks[i];
    if (c.blockIndex !== i + 1) return { valid: false, invalidBlock: c.blockIndex, why: 'index' };
    const expectedPrev = i === 0 ? GENESIS_HASH : blocks[i - 1].hash;
    if (c.previousHash !== expectedPrev) return { valid: false, invalidBlock: c.blockIndex, why: 'link' };
    if (c.hash !== calculateHash(c)) return { valid: false, invalidBlock: c.blockIndex, why: 'hash' };
  }
  return { valid: true, totalBlocks: blocks.length };
}
const sortedVerify = (blocks) => verify([...blocks].sort((a, b) => a.blockIndex - b.blockIndex)); // mimics find().sort()

// ------------------------------------------------------------ helpers
function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const R = rng(SEED);
const ri = (lo, hi) => lo + Math.floor(R() * (hi - lo + 1));
const REASONS = ['Sale', 'Restock', 'Damaged stock', 'Stock adjustment', 'Supplier return'];

function buildChain(n) {
  const chain = []; let prev = GENESIS_HASH; const t0 = Date.UTC(2026, 0, 1);
  for (let i = 1; i <= n; i++) {
    const pid = ri(1, 30);
    let q = ri(-20, 50); if (q === 0) q = 1;
    const b = { blockIndex: i, timestamp: new Date(t0 + i * 60000).toISOString(), productId: String(pid),
      productName: `Product ${pid}`, quantityDelta: q, reason: REASONS[ri(0, REASONS.length - 1)],
      updatedBy: R() < 0.7 ? 'Admin' : 'Staff', previousHash: prev };
    b.hash = calculateHash(b); chain.push(b); prev = b.hash;
  }
  return chain;
}
const clone = (c) => c.map((b) => ({ ...b }));
function rehashFrom(chain, k) { // rewrite hashes k..end so the chain is self-consistent again
  for (let i = k; i < chain.length; i++) {
    chain[i].previousHash = i === 0 ? GENESIS_HASH : chain[i - 1].hash;
    chain[i].hash = calculateHash(chain[i]);
  }
}

// ----------------------------------------------------------- scenarios
// Each returns { chain, expected } where expected = blockIndex that verify() should report
// (null = tampering is invisible to verify()).
const scenarios = [
  { name: 'Edit quantity (hash not updated)', run(c, k) { c[k].quantityDelta += 1; return { chain: c, expected: c[k].blockIndex }; } },
  { name: 'Edit reason text (hash not updated)', run(c, k) { c[k].reason += ' (edited)'; return { chain: c, expected: c[k].blockIndex }; } },
  { name: 'Edit product ID (hash not updated)', run(c, k) { c[k].productId = String(Number(c[k].productId) + 1); return { chain: c, expected: c[k].blockIndex }; } },
  { name: 'Edit entry and recompute its own hash', run(c, k) {
      c[k].quantityDelta += 1; c[k].hash = calculateHash(c[k]);
      return { chain: c, expected: k < c.length - 1 ? c[k + 1].blockIndex : null }; } },
  { name: 'Edit LAST entry and recompute its own hash', pickK: (n) => n - 1, run(c, k) {
      c[k].quantityDelta += 1; c[k].hash = calculateHash(c[k]); return { chain: c, expected: null }; } },
  { name: 'Delete a middle entry', run(c, k) {
      const kk = Math.min(Math.max(k, 1), c.length - 2); const next = c[kk + 1].blockIndex; c.splice(kk, 1);
      return { chain: c, expected: next }; } },
  { name: 'Delete the last entry (truncate)', run(c) { c.pop(); return { chain: c, expected: null }; } },
  { name: 'Swap contents of two adjacent entries', run(c, k) {
      const kk = Math.min(k, c.length - 2); const ia = c[kk].blockIndex, ib = c[kk + 1].blockIndex;
      [c[kk], c[kk + 1]] = [c[kk + 1], c[kk]]; c[kk].blockIndex = ia; c[kk + 1].blockIndex = ib; // positions keep their indices
      return { chain: c, expected: ia }; } },
  { name: 'Insert forged entry (later entries renumbered)', run(c, k) {
      const kk = Math.min(Math.max(k, 1), c.length - 2);
      const prev = c[kk - 1]; const forged = { blockIndex: prev.blockIndex + 1, timestamp: prev.timestamp, productId: '1',
        productName: 'Product 1', quantityDelta: 5, reason: 'Stock adjustment', updatedBy: 'Admin', previousHash: prev.hash };
      forged.hash = calculateHash(forged);
      for (let i = kk; i < c.length; i++) c[i].blockIndex += 1;
      c.splice(kk, 0, forged); return { chain: c, expected: c[kk + 1].blockIndex }; } },
  { name: 'Full rewrite: edit entry and re-hash all later entries', run(c, k) {
      c[k].quantityDelta += 1; rehashFrom(c, k); return { chain: c, expected: null }; } },
];

function runScenario(sc, base, anchor) {
  let detected = 0, located = 0, anchorDetected = 0, either = 0;
  for (let t = 0; t < TRIALS; t++) {
    const k = sc.pickK ? sc.pickK(base.length) : ri(0, base.length - 1);
    const { chain, expected } = sc.run(clone(base), k);
    const v = sortedVerify(chain);
    const det = !v.valid;
    const head = chain.length ? chain[chain.length - 1].hash : GENESIS_HASH;
    const anchorDet = head !== anchor.head || chain.length !== anchor.length;
    if (det) { detected++; if (expected !== null && v.invalidBlock === expected) located++; }
    if (anchorDet) anchorDetected++;
    if (det || anchorDet) either++;
  }
  return { scenario: sc.name, trials: TRIALS, detected, detectionRate: detected / TRIALS,
    correctlyLocated: located, anchorDetected, anchorRate: anchorDetected / TRIALS, eitherRate: either / TRIALS };
}

// ------------------------------------------------------------------ run
console.log(`Ledger tamper test: chain length ${N}, ${TRIALS} trials per scenario, seed ${SEED}`);
const base = buildChain(N);
if (!verify(base).valid) { console.error('Baseline chain failed to verify - aborting'); process.exit(1); }
const anchor = { head: base[base.length - 1].hash, length: base.length };
const results = scenarios.map((sc) => runScenario(sc, base, anchor));

const pct = (x) => (100 * x).toFixed(1) + '%';
let md = `| Tampering scenario | Trials | Detected by verify() | Correct entry reported | Detected by head-hash anchor | Detected by either |\n|:--|--:|--:|--:|--:|--:|\n`;
let tex = '\\begin{tabular}{lrrrr}\n\\hline\nScenario & Trials & verify() & Anchor & Either \\\\\n\\hline\n';
for (const r of results) {
  md += `| ${r.scenario} | ${r.trials} | ${pct(r.detectionRate)} | ${r.detectionRate ? pct(r.correctlyLocated / r.detected) : '-'} | ${pct(r.anchorRate)} | ${pct(r.eitherRate)} |\n`;
  tex += `${r.scenario} & ${r.trials} & ${pct(r.detectionRate).replace('%', '\\%')} & ${pct(r.anchorRate).replace('%', '\\%')} & ${pct(r.eitherRate).replace('%', '\\%')} \\\\\n`;
}
tex += '\\hline\n\\end{tabular}\n';
console.log('\n' + md);

// ---------------------------------------------------------- performance
console.log('Verification performance (in-memory; excludes MongoDB I/O):');
const perf = [];
for (const size of SIZES) {
  const chain = buildChain(size);
  const times = [];
  for (let r = 0; r < 5; r++) { const t0 = performance.now(); const v = verify(chain); times.push(performance.now() - t0); if (!v.valid) throw new Error('verify failed'); }
  times.sort((a, b) => a - b); const med = times[2];
  const t1 = performance.now(); buildChain(size); const build = performance.now() - t1;
  perf.push({ entries: size, verifyMsMedian: med, entriesPerSec: Math.round(size / (med / 1000)), appendMsPerEntry: build / size });
}
let pmd = '| Entries | Verification time (ms, median of 5) | Entries per second | Hash+append cost per entry (ms) |\n|--:|--:|--:|--:|\n';
let ptex = '\\begin{tabular}{rrrr}\n\\hline\nEntries & Verify (ms) & Entries/s & Append (ms/entry) \\\\\n\\hline\n';
for (const p of perf) {
  pmd += `| ${p.entries} | ${p.verifyMsMedian.toFixed(1)} | ${p.entriesPerSec} | ${p.appendMsPerEntry.toFixed(4)} |\n`;
  ptex += `${p.entries} & ${p.verifyMsMedian.toFixed(1)} & ${p.entriesPerSec} & ${p.appendMsPerEntry.toFixed(4)} \\\\\n`;
}
ptex += '\\hline\n\\end{tabular}\n';
console.log(pmd);

fs.writeFileSync(path.join(OUT, 'tamper_results.json'), JSON.stringify({ n: N, trials: TRIALS, seed: SEED, node: process.version, results, perf }, null, 2));
fs.writeFileSync(path.join(OUT, 'tamper_table.md'), md);
fs.writeFileSync(path.join(OUT, 'tamper_table.tex'), tex);
fs.writeFileSync(path.join(OUT, 'performance_table.md'), pmd);
fs.writeFileSync(path.join(OUT, 'performance_table.tex'), ptex);
console.log(`Files written to ${OUT}/`);