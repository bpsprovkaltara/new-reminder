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

export async function replaceNational(prisma: PrismaClient, rows: Array<{ date: string; name: string }>): Promise<void> {
  await prisma.holiday.deleteMany({ where: { isNational: true } });
  for (const row of rows) {
    await prisma.holiday.upsert({
      where: { date: row.date },
      create: { date: row.date, name: row.name, isNational: true },
      update: { name: row.name, isNational: true },
    });
  }
}

export async function listUpcoming(prisma: PrismaClient, fromDate: string, limit: number): Promise<Array<{ date: string; name: string; is_national: boolean }>> {
  const rows = await prisma.holiday.findMany({
    where: { date: { gte: fromDate } },
    orderBy: { date: 'asc' },
    take: limit,
  });
  return rows.map((r) => ({ date: r.date, name: r.name, is_national: r.isNational }));
}
