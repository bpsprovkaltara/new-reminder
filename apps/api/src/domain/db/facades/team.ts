import * as teamRepo from '../../repositories/team.repository';
import { p } from './prisma';

export async function listTeams() {
  return teamRepo.listTeams(p());
}

export async function getTeam(id: string) {
  return teamRepo.getTeam(p(), id);
}

export async function upsertTeam(input: { id: string; name: string }) {
  return teamRepo.upsertTeam(p(), input);
}

export async function updateTeamName(id: string, name: string) {
  return teamRepo.updateTeamName(p(), id, name);
}

export async function deleteTeam(id: string): Promise<boolean> {
  return teamRepo.deleteTeam(p(), id);
}

export async function listTeamMembers(teamId: string) {
  return teamRepo.listTeamMembers(p(), teamId);
}

export async function listTeamMemberPhones(teamId: string): Promise<string[]> {
  return teamRepo.listTeamMemberPhones(p(), teamId);
}

export async function addTeamMembers(teamId: string, phones: string[]) {
  return teamRepo.addTeamMembers(p(), teamId, phones);
}

export async function removeTeamMember(teamId: string, phone: string): Promise<boolean> {
  return teamRepo.removeTeamMember(p(), teamId, phone);
}

export async function replaceTeamMembers(teamId: string, phones: string[]) {
  return teamRepo.replaceTeamMembers(p(), teamId, phones);
}
