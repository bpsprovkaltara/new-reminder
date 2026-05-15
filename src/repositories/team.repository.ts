import type { PrismaClient } from '@prisma/client';
import type { TeamMemberRecord, TeamRecord } from '../db/types';

function toTeamRecord(row: {
  id: string;
  name: string;
  createdAt?: Date;
  updatedAt?: Date;
  _count?: { members?: number };
}): TeamRecord {
  return {
    id: row.id,
    name: row.name,
    member_count: row._count?.members,
    created_at: row.createdAt?.toISOString(),
    updated_at: row.updatedAt?.toISOString(),
  };
}

export async function listTeams(prisma: PrismaClient): Promise<TeamRecord[]> {
  const rows = await prisma.team.findMany({
    orderBy: [{ id: 'asc' }],
    include: { _count: { select: { members: true } } },
  });
  return rows.map(toTeamRecord);
}

export async function getTeam(prisma: PrismaClient, id: string): Promise<TeamRecord | null> {
  const row = await prisma.team.findUnique({
    where: { id },
    include: { _count: { select: { members: true } } },
  });
  return row ? toTeamRecord(row) : null;
}

export async function upsertTeam(
  prisma: PrismaClient,
  { id, name }: { id: string; name: string },
): Promise<TeamRecord> {
  const row = await prisma.team.upsert({
    where: { id },
    create: { id, name },
    update: { name },
    include: { _count: { select: { members: true } } },
  });
  return toTeamRecord(row);
}

export async function updateTeamName(
  prisma: PrismaClient,
  id: string,
  name: string,
): Promise<TeamRecord | null> {
  try {
    const row = await prisma.team.update({
      where: { id },
      data: { name },
      include: { _count: { select: { members: true } } },
    });
    return toTeamRecord(row);
  } catch {
    return null;
  }
}

export async function deleteTeam(prisma: PrismaClient, id: string): Promise<boolean> {
  const result = await prisma.team.deleteMany({ where: { id } });
  return result.count > 0;
}

export async function listTeamMembers(
  prisma: PrismaClient,
  teamId: string,
): Promise<TeamMemberRecord[]> {
  const rows = await prisma.teamMember.findMany({
    where: { teamId },
    include: { user: { select: { name: true, isActive: true } } },
    orderBy: [{ phone: 'asc' }],
  });
  return rows.map((r) => ({
    team_id: r.teamId,
    phone: r.phone,
    name: r.user?.name ?? '',
  }));
}

export async function listTeamMemberPhones(
  prisma: PrismaClient,
  teamId: string,
): Promise<string[]> {
  const rows = await prisma.teamMember.findMany({
    where: { teamId },
    select: { phone: true },
  });
  return rows.map((r) => r.phone);
}

export async function addTeamMembers(
  prisma: PrismaClient,
  teamId: string,
  phones: string[],
): Promise<{ added: number; skipped: number }> {
  if (phones.length === 0) return { added: 0, skipped: 0 };
  const unique = Array.from(new Set(phones.map((p) => p.trim()).filter(Boolean)));
  const result = await prisma.teamMember.createMany({
    data: unique.map((phone) => ({ teamId, phone })),
    skipDuplicates: true,
  });
  return { added: result.count, skipped: unique.length - result.count };
}

export async function removeTeamMember(
  prisma: PrismaClient,
  teamId: string,
  phone: string,
): Promise<boolean> {
  const result = await prisma.teamMember.deleteMany({ where: { teamId, phone } });
  return result.count > 0;
}

export async function replaceTeamMembers(
  prisma: PrismaClient,
  teamId: string,
  phones: string[],
): Promise<{ count: number }> {
  const unique = Array.from(new Set(phones.map((p) => p.trim()).filter(Boolean)));
  await prisma.$transaction([
    prisma.teamMember.deleteMany({ where: { teamId } }),
    prisma.teamMember.createMany({
      data: unique.map((phone) => ({ teamId, phone })),
      skipDuplicates: true,
    }),
  ]);
  return { count: unique.length };
}
