import { describe, test, expect } from 'vitest';
import {
  computeGlobalOutboundDelayMs,
  enqueueOutbound,
} from '../../src/modules/whatsapp/outbound';
import {
  computePerPhoneThrottleMs,
  isVerifiedContact,
} from '../../src/infra/outbound-throttle';

describe('outbound pacing (global gate + per-phone profiles)', () => {
  test('computeGlobalOutboundDelayMs applies configured min/max range for normal wave lane and fast spacing for urgent lane', () => {
    const low = computeGlobalOutboundDelayMs({
      lane: 'normal',
      globalMinDelayMs: 4000,
      globalMaxDelayMs: 8000,
      random: () => 0,
    });
    const mid = computeGlobalOutboundDelayMs({
      lane: 'normal',
      globalMinDelayMs: 4000,
      globalMaxDelayMs: 8000,
      random: () => 0.5,
    });
    const high = computeGlobalOutboundDelayMs({
      lane: 'normal',
      globalMinDelayMs: 4000,
      globalMaxDelayMs: 8000,
      random: () => 0.9999,
    });
    expect(low).toBe(4000);
    expect(mid).toBe(6000);
    expect(high).toBe(8000);

    // Clamps safely if max < min
    expect(
      computeGlobalOutboundDelayMs({
        lane: 'normal',
        globalMinDelayMs: 5000,
        globalMaxDelayMs: 2000,
        random: () => 0.5,
      }),
    ).toBe(5000);

    // Urgent lane uses fast interactive spacing (0 in unit-env where OUTBOUND_MIN_DELAY_MS=0)
    const urgentDelay = computeGlobalOutboundDelayMs({
      lane: 'urgent',
      globalMinDelayMs: 4000,
      globalMaxDelayMs: 8000,
      random: () => 0.5,
    });
    expect(urgentDelay).toBeLessThan(1000);
  });

  test('enqueueOutbound prioritizes urgent tasks ahead of queued normal tasks', async () => {
    const order: string[] = [];
    let releaseBlock!: () => void;
    const blocker = new Promise<void>((resolve) => {
      releaseBlock = resolve;
    });

    // Occupy outbound concurrency slots (default 2)
    const p1 = enqueueOutbound(async () => {
      await blocker;
      order.push('slot1');
    }, { lane: 'urgent', delayOverrideMs: 0 });
    const p2 = enqueueOutbound(async () => {
      await blocker;
      order.push('slot2');
    }, { lane: 'urgent', delayOverrideMs: 0 });

    // Queue normal first, then urgent while slots are busy
    const pNormal = enqueueOutbound(async () => {
      order.push('normal');
    }, { lane: 'normal', delayOverrideMs: 0 });
    const pUrgent = enqueueOutbound(async () => {
      order.push('urgent');
    }, { lane: 'urgent', delayOverrideMs: 0 });

    releaseBlock();
    await Promise.all([p1, p2, pNormal, pUrgent]);

    expect(order.indexOf('urgent')).toBeLessThan(order.indexOf('normal'));
  });

  test('computePerPhoneThrottleMs uses faster trusted profile for Verified contacts and default for others', () => {
    const cfg = {
      perPhoneMinMs: 3000,
      perPhoneJitterMs: 2000,
      perPhoneTrustedMinMs: 1000,
      perPhoneTrustedJitterMs: 500,
    };

    const trustedDelay = computePerPhoneThrottleMs({
      trusted: true,
      config: cfg,
      random: () => 0.5,
    });
    const defaultDelay = computePerPhoneThrottleMs({
      trusted: false,
      config: cfg,
      random: () => 0.5,
    });

    expect(trustedDelay).toBe(1250);
    expect(defaultDelay).toBe(4000);
    expect(trustedDelay).toBeLessThan(defaultDelay);
  });

  test('isVerifiedContact supports T2 contactTrust field and interaction fallback', () => {
    expect(isVerifiedContact({ contactTrust: 'verified' })).toBe(true);
    expect(isVerifiedContact({ contactTrust: 'cold' })).toBe(false);
    expect(isVerifiedContact({ contactTrust: 'cold' }, true)).toBe(false);
    expect(isVerifiedContact({}, true)).toBe(true);
    expect(isVerifiedContact({}, false)).toBe(false);
    expect(isVerifiedContact(null, false)).toBe(false);
  });
});
