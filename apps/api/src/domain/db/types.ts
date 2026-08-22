export type ActiveUser = { phone: string };
export type Role = 'user' | 'admin';
export type FlowKind = 'registration' | 'leave' | 'pause';
export type FlowStateRecord = {
  phone: string;
  kind: FlowKind;
  data: Record<string, unknown>;
  updatedAt: Date;
};
export type UserRow = {
  phone: string;
  name: string;
  role: Role;
  isActive: boolean;
  reminderPagi?: string;
  reminderSore?: string;
  hariKerja?: string;
  maxFollowups?: number;
};
export type ReminderType = string;
export type AttendanceMethod = 'manual' | 'auto';
export type ReminderDefinition = {
  id: string;
  title: string;
  time: string;
  days: string;
  messageTemplate: string;
  target: string;
  teamId?: string | null;
  maxFollowups: number;
  isActive: boolean;
};
export type TeamRecord = {
  id: string;
  name: string;
  memberCount?: number;
  createdAt?: string;
  updatedAt?: string;
};
export type TeamMemberRecord = {
  teamId: string;
  phone: string;
  name?: string;
};
export type ReminderCompletionRecord = {
  phone: string;
  date: string;
  reminderId: string;
  confirmedAt: string;
  method: AttendanceMethod;
};
export type AttendanceLogRecord = {
  phone: string;
  date: string;
  type: ReminderType;
  confirmedAt: string;
  method: AttendanceMethod;
};
export type AutoResendRecord = {
  phone: string;
  date: string;
  reminderId?: string;
  type?: string;
  followupCount: number;
  maxFollowups: number;
  nextRunAt: string;
  name: string;
  reminderTitle?: string;
};
export type LeaveStatus = 'approved' | 'pending' | 'cancelled' | 'rejected';
export type LeaveRecord = {
  id: number;
  phone: string;
  startDate: string;
  endDate: string;
  reason: string;
  status: LeaveStatus;
};
export type DefaultReminderResult = {
  oldDefault: string;
  newDefault: string;
  updatedCount: number;
};
export type UserStats = {
  totalUsers: number;
  activeUsers: number;
  onLeaveToday: number;
  completionSummary: Array<{ reminderId: string; title: string; count: number }>;
};
