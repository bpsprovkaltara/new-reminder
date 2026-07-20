import { defaults } from '../config/defaults';
import type { UserRow } from '../db/types';

export function userHasWorkingDay(user: UserRow, day: number): boolean {
  try {
    const days = JSON.parse(user.hari_kerja ?? JSON.stringify(defaults.HARI_KERJA)) as number[];
    return days.includes(day);
  } catch {
    return (defaults.HARI_KERJA as readonly number[]).includes(day);
  }
}
