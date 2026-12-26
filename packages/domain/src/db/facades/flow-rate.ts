import * as flowRepo from '../../repositories/flow.repository';
import * as rateRepo from '../../repositories/rate-limit.repository';
import { p } from './prisma';

export async function saveFlowState(
  phone: string,
  kind: import('../types').FlowKind,
  data: Record<string, unknown>,
): Promise<void> {
  await flowRepo.saveFlow(p(), phone, kind, data);
}

export async function getFlowState(phone: string) {
  return flowRepo.getFlow(p(), phone);
}

export async function clearFlowState(phone: string): Promise<void> {
  await flowRepo.clearFlow(p(), phone);
}

export async function checkRateLimit(
  phone: string,
  maxMessages: number,
  windowSeconds: number,
): Promise<{ allowed: boolean; count: number; resetIn: number }> {
  return rateRepo.checkAndRecord(p(), phone, maxMessages, windowSeconds);
}
