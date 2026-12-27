import { metrics } from '../metrics';
import { isReachOutBlocked } from '../infra/reachout-suppression';

/**
 * Blast recipient selection, extracted from message.controller.ts cmdBroadcast
 * (audit C1) — behavior must not change. The service owns the anti-ban
 * filtering (hard cap, 463 suppression skip, cold-contact skip) and its
 * counters; enqueueing and user replies stay with the caller.
 */

export type BlastSelection = {
  /** Phones accepted for enqueueing. */
  validPhones: string[];
  /** Total candidate phones after sender/bot exclusion, before the cap. */
  candidatesCount: number;
  skippedBlocked: number;
  skippedCold: number;
  /** True when candidates were cut by the hard cap. */
  truncated: boolean;
};

export async function selectBlastRecipients(params: {
  allPhones: string[];
  senderPhone: string;
  botPhone: string;
  botId?: string;
  botPhones?: Iterable<string>;
  maxRecipients: number;
  skipColdContacts: boolean;
  getPhonesWithInteraction: (phones: string[]) => Promise<Set<string>>;
}): Promise<BlastSelection> {
  const { allPhones, senderPhone, botPhone, maxRecipients } = params;
  const excludedPhones = new Set<string>([senderPhone, botPhone]);
  if (params.botPhones) {
    for (const p of params.botPhones) {
      if (p) excludedPhones.add(p);
    }
  }

  // Exclude the sender and all registered bot numbers.
  const candidates = allPhones.filter((phone) => !excludedPhones.has(phone));

  // Hard cap to limit blast exposure.
  const capped = candidates.slice(0, maxRecipients);

  // Pre-compute which phones have interacted before (warm) vs cold contacts.
  let warmPhones: Set<string> | null = null;
  if (params.skipColdContacts) {
    warmPhones = await params.getPhonesWithInteraction(capped);
  }

  const selection: BlastSelection = {
    validPhones: [],
    candidatesCount: candidates.length,
    skippedBlocked: 0,
    skippedCold: 0,
    truncated: candidates.length > maxRecipients,
  };

  for (const phone of capped) {
    // Skip phones flagged with a 463 reach-out restriction for this bot.
    if (await isReachOutBlocked(phone, params.botId)) {
      selection.skippedBlocked += 1;
      metrics.blastTotal.inc({ result: 'skipped_blocked' });
      continue;
    }
    // Skip cold contacts (never interacted) to reduce 463 risk.
    if (warmPhones && !warmPhones.has(phone)) {
      selection.skippedCold += 1;
      metrics.blastTotal.inc({ result: 'skipped_cold' });
      continue;
    }
    selection.validPhones.push(phone);
  }

  return selection;
}
