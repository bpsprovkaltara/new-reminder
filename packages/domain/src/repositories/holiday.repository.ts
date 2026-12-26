import type { PrismaClient } from '@prisma/client';

export async function existsOnDate(prisma: PrismaClient, date: string): Promise<boolean> {
  const n = await prisma.holiday.count({ where: { date } });
  return n > 0;
}

export async function findOne(prisma: PrismaClient, date: string): Promise<{ date: string; name: string; is_national: boolean } | null> {
  const row = await prisma.holiday.findUnique({ where: { date } });
  if (!row) return null;
  return { date: row.date, name: row.name, is_national: row.isNational };
}

export async function upsertHoliday(
  prisma: PrismaClient,
  date: string,
  name: string,
  isNational: boolean,
): Promise<void> {
  await prisma.holiday.upsert({
    where: { date },
    create: { date, name, isNational },
    update: { name, isNational },
  });
}

/** Insert only missing dates; existing rows (admin edits) are never touched. Returns inserted count. */
export async function insertMissing(
  prisma: PrismaClient,
  rows: Array<{ date: string; name: string; isNational: boolean }>,
): Promise<number> {
  const res = await prisma.holiday.createMany({ data: rows, skipDuplicates: true });
  return res.count;
}

export async function replaceNational(prisma: PrismaClient, rows: Array<{ date: string; name: string }>): Promise<void> {
  const seen = new Set<string>();
  const deduped = rows.filter((r) => {
    if (seen.has(r.date)) return false;
    seen.add(r.date);
    return true;
  });
  await prisma.$transaction([
    prisma.holiday.deleteMany({ where: { isNational: true } }),
    prisma.holiday.createMany({
      data: deduped.map((r) => ({ date: r.date, name: r.name, isNational: true })),
      skipDuplicates: true,
    }),
  ]);
}

export async function countByNational(prisma: PrismaClient): Promise<{ national: number; manual: number }> {
  const [national, manual] = await Promise.all([
    prisma.holiday.count({ where: { isNational: true } }),
    prisma.holiday.count({ where: { isNational: false } }),
  ]);
  return { national, manual };
}

export async function listUpcoming(prisma: PrismaClient, fromDate: string, limit: number): Promise<Array<{ date: string; name: string; is_national: boolean }>> {
  const rows = await prisma.holiday.findMany({
    where: { date: { gte: fromDate } },
    orderBy: { date: 'asc' },
    take: limit,
  });
  return rows.map((r) => ({ date: r.date, name: r.name, is_national: r.isNational }));
}

export async function listInYear(prisma: PrismaClient, year: string): Promise<Array<{ date: string; name: string; is_national: boolean }>> {
  const rows = await prisma.holiday.findMany({
    where: { date: { startsWith: `${year}-` } },
    orderBy: { date: 'asc' },
  });
  return rows.map((r) => ({ date: r.date, name: r.name, is_national: r.isNational }));
}

export async function deleteByDate(prisma: PrismaClient, date: string): Promise<boolean> {
  const res = await prisma.holiday.deleteMany({ where: { date } });
  return res.count > 0;
}

/** Returns all holiday dates (YYYY-MM-DD) within a YYYY-MM prefix for monthly workday evaluation. */
export async function listDatesInMonth(
  prisma: PrismaClient,
  yearMonth: string,
): Promise<Set<string>> {
  const rows = await prisma.holiday.findMany({
    where: { date: { startsWith: `${yearMonth}-` } },
    select: { date: true },
  });
  return new Set(rows.map((r) => r.date));
}
