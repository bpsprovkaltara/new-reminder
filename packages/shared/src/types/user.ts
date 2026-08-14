export type Role = 'user' | 'admin';

export type User = {
  phone: string;
  name: string;
  role: Role;
  isActive: boolean;
  reminderPagi: string;
  reminderSore: string;
  hariKerja: number[];
  maxFollowups: number;
};

export type UserCreateInput = {
  phone: string;
  name: string;
  role?: Role;
};

export type UserPatchInput = {
  name?: string;
  role?: Role;
  reminderPagi?: string;
  reminderSore?: string;
  hariKerja?: number[];
  maxFollowups?: number;
  isActive?: boolean;
};

export type Leave = {
  id: number;
  phone: string;
  startDate: string;
  endDate: string;
  reason: string;
  status: 'approved' | 'pending' | 'cancelled';
};
