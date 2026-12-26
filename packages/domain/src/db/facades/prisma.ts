import { getPrisma } from '../../infra/prisma';

export function p() {
  return getPrisma();
}
