import * as db from '../db/database';
import { isMenaraSyncConfigured, runMenaraIncremental, runMenaraSnapshot } from '../services/menara-sync.service';

/** Usage: bun run users:sync-menara -- [--snapshot [--dry-run]] (default: incremental). */
async function main(): Promise<void> {
  if (!isMenaraSyncConfigured()) throw new Error('MENARA_BASE_URL dan MENARA_API_KEY wajib diisi.');
  const args = new Set(process.argv.slice(2));
  if (args.has('--dry-run') && !args.has('--snapshot')) throw new Error('--dry-run hanya untuk --snapshot.');
  await db.connect();
  try {
    const summary = args.has('--snapshot')
      ? await runMenaraSnapshot({ dryRun: args.has('--dry-run') })
      : await runMenaraIncremental();
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await db.close();
  }
}

main().catch((error) => {
  const code = error instanceof Error && 'code' in error ? ` (${String(error.code)})` : '';
  console.error(`[users:sync-menara] gagal${code}:`, error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
