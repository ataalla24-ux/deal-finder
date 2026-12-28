// Offline only. Input must come from an independently checked usage receipt.
// Never infer completion from elapsed time or call the provider a second time.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { meteredUsageUsd, meteredImageUsageUsd, DEAL_IMAGE_GENERATION_MODEL, loadAiCreditPolicy } from '../scraper/ai-credit-budget.js';

export function reconcileUsageReceipts(ledger, receipts, policy) {
  function reject() { throw Error('Unmatched, conflicting or incomplete usage receipt'); }
  if (policy.mode !== 'provider-enforced' || ledger.version !== 1 || ledger.creditPeriod !== policy.periodId
      || !Array.isArray(receipts) || !Array.isArray(ledger.reservations)) reject();
  const reservations = ledger.reservations.slice();
  const index = new Map(reservations.map((row, i) => [row.id, i]));
  const used = new Set(reservations.map(row => row.usageReceiptHash).filter(Boolean));
  if (index.size !== reservations.length) reject();
  for (const receipt of receipts) {
    const i = index.get(receipt.reservationId), row = reservations[i];
    if (!row || !row.id || row.count !== 1 || row.at !== receipt.reservedAt || row.model !== receipt.model
      || row.creditPeriod !== ledger.creditPeriod || receipt.creditPeriod !== ledger.creditPeriod
      || typeof receipt.providerReceiptId !== 'string' || !receipt.providerReceiptId.trim()) reject();
    const hash = createHash('sha256').update(receipt.providerReceiptId.trim()).digest('hex');
    const usage = receipt.usage, input = usage?.input_tokens, output = usage?.output_tokens;
    if (![input,output,usage?.total_tokens].every(n => Number.isSafeInteger(n) && n > 0) || usage.total_tokens !== input + output) reject();
    const image = row.model === DEAL_IMAGE_GENERATION_MODEL;
    const usd = image ? meteredImageUsageUsd(usage) : meteredUsageUsd(row.model, input, output);
    if (!Number.isFinite(usd) || usd <= 0) reject();
    if (row.status === 'settled' && row.usageReceiptHash === hash && row.usd === usd
      && row.inputTokens === input && row.outputTokens === output) continue;
    if (row.status !== 'reserved' || used.has(hash) || row.usageReceiptHash) reject();
    used.add(hash);
    reservations[i] = { ...row, status: 'settled', usd, inputTokens: input, outputTokens: output, usageReceiptHash: hash,
      ...(image ? { inputTextTokens: usage.input_tokens_details.text_tokens, inputImageTokens: usage.input_tokens_details.image_tokens } : {}) };
  }
  return { ...ledger, reservations };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [ledger, receipts, destination] = process.argv.slice(2);
  if (!ledger || !receipts || !destination) throw Error('Expected ledger.json receipts.json new-local-ledger.json');
  const read = file => JSON.parse(readFileSync(file, 'utf8'));
  const result = reconcileUsageReceipts(read(ledger), read(receipts), loadAiCreditPolicy());
  writeFileSync(destination, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
