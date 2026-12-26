import * as holidayRepo from '../../repositories/holiday.repository';
import { p } from './prisma';

export async function isHoliday(date: string): Promise<boolean> {
  return holidayRepo.existsOnDate(p(), date);
}

export async function getHoliday(date: string) {
  return holidayRepo.findOne(p(), date);
}

export async function addHoliday(date: string, name: string, isNational = false): Promise<void> {
  await holidayRepo.upsertHoliday(p(), date, name, isNational);
}

export async function replaceNationalHolidays(rows: Array<{ date: string; name: string }>): Promise<void> {
  await holidayRepo.replaceNational(p(), rows);
}

export async function countHolidays(): Promise<{ national: number; manual: number }> {
  return holidayRepo.countByNational(p());
}

export async function getUpcomingHolidays(limit = 10) {
  const from = new Date().toISOString().slice(0, 10);
  return holidayRepo.listUpcoming(p(), from, limit);
}

/** All holidays of one year (YYYY), past dates included. */
export async function listHolidaysInYear(year: string) {
  return holidayRepo.listInYear(p(), year);
}

export async function deleteHoliday(date: string): Promise<boolean> {
  return holidayRepo.deleteByDate(p(), date);
}

export async function listHolidaysInMonth(yearMonth: string): Promise<Set<string>> {
  return holidayRepo.listDatesInMonth(p(), yearMonth);
}
