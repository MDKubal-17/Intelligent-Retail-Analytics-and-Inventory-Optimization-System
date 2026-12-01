import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import csv from 'csv-parser';
import { format } from '@fast-csv/format';
import Transaction from '../models/Transaction.js';
import { addTransaction, calculateHash } from '../blockchain.js';

const router = express.Router();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// const CSV_PATH = "D:/Final_year_project/retail-analytics-backend/data/inventory_transactions.csv";
const CSV_PATH = path.join(__dirname, '../../reatail-anaytics-backend/data/inventory_data.csv',);
const TRANSACTIONS_CSV_PATH ="D:/Final_year_project/retail-analytics-backend/data/inventory_transactions.csv";
// Helper to look up Product Name from CSV matching your exact headers
function findProductNameFromCSV(productId) {
	return new Promise((resolve) => {
		if (!fs.existsSync(CSV_PATH)) {
			console.log('⚠️ CSV file not found at:', CSV_PATH);
			return resolve(null);
		}

		let foundName = null;
		const targetId = String(productId).trim();

		fs.createReadStream(CSV_PATH)
			.pipe(csv())
			.on('data', (row) => {
				// Normalize keys (handles product_id, Product_ID, productId)
				const rowIdKey = Object.keys(row).find(
					(k) =>
						k.trim().toLowerCase() === 'product_id' ||
						k.trim().toLowerCase() === 'productid',
				);
				const rowNameKey = Object.keys(row).find(
					(k) =>
						k.trim().toLowerCase() === 'product' ||
						k.trim().toLowerCase() === 'productname' ||
						k.trim().toLowerCase() === 'name',
				);

				if (rowIdKey && String(row[rowIdKey]).trim() === targetId) {
					foundName = rowNameKey ? row[rowNameKey].trim() : null;
				}
			})
			.on('end', () => {
				console.log(
					`🔍 CSV Lookup for Product ID "${targetId}" -> Found: "${foundName}"`,
				);
				resolve(foundName);
			})
			.on('error', (err) => {
				console.error('❌ Error reading CSV:', err);
				resolve(null);
			});
	});
}

// POST: Record stock change in MongoDB ledger & update CSV
router.post('/update-stock', async (req, res) => {
	const {
		productId,
		quantityDelta,
		reason,
		updatedBy = 'Admin',
		productName: providedName,
	} = req.body;

	if (!productId || quantityDelta === undefined || !reason) {
		return res
			.status(400)
			.json({ success: false, error: 'Missing required parameters' });
	}

	try {
		// 1. Resolve product name from CSV using updated header lookup
		const csvProductName = await findProductNameFromCSV(productId);
		const productName =
			providedName || csvProductName || `Product ${productId}`;

		// 2. Append to the hash-linked ledger through the single ledger module,
		//    so the stored hash always matches what verifyBlockchain() recomputes.
		const newTransaction = await addTransaction({
			productId,
			productName,
			quantityDelta,
			reason,
			updatedBy,
		});
		const hash = newTransaction.hash;

		// 4. Sync updated stock quantity in CSV
		let records = [];
		if (fs.existsSync(CSV_PATH)) {
			fs.createReadStream(CSV_PATH)
				.pipe(csv())
				.on('data', (row) => {
					const rowId = row.product_id || row.productId || row.Product_ID;
					if (String(rowId).trim() === String(productId).trim()) {
						const currentQty = parseInt(
							row.current_stock ||
								row.Quantity ||
								row.quantity ||
								row.Stock ||
								0,
						);
						if (row.current_stock !== undefined) {
							row.current_stock = (
								currentQty + parseInt(quantityDelta)
							).toString();
						} else if (row.Quantity !== undefined) {
							row.Quantity = (currentQty + parseInt(quantityDelta)).toString();
						}
					}
					records.push(row);
				})
				.on('end', () => {
					const writeStream = fs.createWriteStream(CSV_PATH);
					const csvStream = format({ headers: true });
					csvStream.pipe(writeStream);
					records.forEach((rec) => csvStream.write(rec));
					csvStream.end();

					return res.status(200).json({
						success: true,
						blockHash: hash,
						data: newTransaction,
						message:
							'Stock change logged to MongoDB ledger and synced with CSV.',
					});
				});
		} else {
			res.status(200).json({
				success: true,
				blockHash: hash,
				data: newTransaction,
				message: 'Logged to MongoDB ledger (CSV path not found).',
			});
		}
	} catch (err) {
		res.status(500).json({ success: false, error: err.message });
	}
});

// GET: Fetch all transactions from MongoDB for UI
router.get('/transactions', async (req, res) => {
	try {
		const transactions = await Transaction.find().sort({ blockIndex: -1 });

		res.status(200).json({ success: true, data: transactions });
	} catch (err) {
		res.status(500).json({ success: false, message: err.message });
	}
});

// NOTE: the former /backfill-names endpoint was removed. productName is part of
// the hashed ledger content, so editing it on stored entries breaks verification.
// Resolve names before an entry is written (see /update-stock) instead.

router.post("/import-transactions-csv", async (req, res) => {
  try {
    if (!fs.existsSync(TRANSACTIONS_CSV_PATH)) {
      return res.status(404).json({
        success: false,
        error: `CSV file not found: ${TRANSACTIONS_CSV_PATH}`,
      });
    }

    const rows = await new Promise((resolve, reject) => {
      const result = [];

      fs.createReadStream(TRANSACTIONS_CSV_PATH)
        .pipe(csv())
        .on("data", (row) => result.push(row))
        .on("end", () => resolve(result))
        .on("error", reject);
    });

    let lastBlock = await Transaction.findOne().sort({ blockIndex: -1 });
    let blockIndex = lastBlock ? lastBlock.blockIndex + 1 : 1;
    let previousHash = lastBlock ? lastBlock.hash : "0";

    let imported = 0;
    let skipped = 0;

    for (const row of rows) {
      const transactionId = String(row.transaction_id || "").trim();
      const productId = String(row.product_id || "").trim();
      const productName = String(row.product || "").trim();
      const quantityDelta = Number(row.quantity_change);
      const reason = String(row.reason || row.action || "").trim();

      if (
        !transactionId ||
        !productId ||
        !productName ||
        !Number.isFinite(quantityDelta) ||
        !reason
      ) {
        skipped++;
        continue;
      }

      // Avoid importing the same CSV transaction twice.
      const existing = await Transaction.findOne({ transactionId });

      if (existing) {
        skipped++;
        continue;
      }

      const timestamp = row.date
        ? new Date(row.date).toISOString()
        : new Date().toISOString();

      const updatedBy = "CSV Import";

      const data = {
        productId,
        productName,
        quantityDelta,
        reason,
        updatedBy,
      };

      const hash = calculateHash({
        blockIndex,
        timestamp,
        productId,
        productName,
        quantityDelta,
        reason,
        updatedBy,
        previousHash,
      });

      const transaction = new Transaction({
        transactionId,
        blockIndex,
        timestamp,
        productId,
        productName,
        quantityDelta,
        reason,
        updatedBy,
        previousHash,
        hash,
      });

      await transaction.save();

      previousHash = hash;
      blockIndex++;
      imported++;
    }

    return res.json({
      success: true,
      message: "CSV transaction import completed.",
      imported,
      skipped,
      totalRows: rows.length,
    });
  } catch (err) {
    console.error("CSV transaction import failed:", err);

    return res.status(500).json({
      success: false,
      error: err.message,
    });
  }
});


export default router;
