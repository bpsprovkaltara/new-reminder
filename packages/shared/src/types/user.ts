export type Role = 'user' | 'admin';
export type ContactTrust = 'cold' | 'verified';

export type User = {
  phone: string;
  name: string;
  role: Role;
  isActive: boolean;
  contactTrust: ContactTrust;
  verifiedAt: string | null;
  menaraPegawaiId: string | null;
  reminderPagi: string;
  reminderSore: string;
  hariKerja: number[];
  maxFollowups: number;
};

export type MenaraAnomalyReason = 'missingPhone' | 'phoneConflict';

export type MenaraAnomaly = {
  id: string;
  nip: string;
  namaLengkap: string;
  unitKerja: string | null;
  status: string;
  nomorHp: string | null;
  reason: MenaraAnomalyReason;
  conflictUserPhone: string | null;
  conflictMenaraPegawaiId: string | null;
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

export type MuteSource = 'self_service' | 'menara_sync' | 'admin';

export type Leave = {
  id: number;
  phone: string;
  startDate: string;
  endDate: string;
  reason: string;
  status: 'approved' | 'pending' | 'cancelled' | 'rejected';
  source: MuteSource;
};
