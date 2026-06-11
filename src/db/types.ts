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
  is_active: boolean;
  reminder_pagi?: string;
  reminder_sore?: string;
  hari_kerja?: string;
  max_followups?: number;
};
export type ReminderType = string;
export type AttendanceMethod = 'manual' | 'auto';
export type ReminderDefinition = {
  id: string;
  title: string;
  time: string;
  days: string;
  message_template: string;
  target: string;
  team_id?: string | null;
  max_followups: number;
  is_active: boolean;
};
export type TeamRecord = {
  id: string;
  name: string;
  member_count?: number;
  created_at?: string;
  updated_at?: string;
};
export type TeamMemberRecord = {
  team_id: string;
  phone: string;
  name?: string;
};
export type ReminderCompletionRecord = {
  phone: string;
  date: string;
  reminder_id: string;
  confirmed_at: string;
  method: AttendanceMethod;
};
export type AttendanceLogRecord = {
  phone: string;
  date: string;
  type: ReminderType;
  confirmed_at: string;
  method: AttendanceMethod;
};
export type AutoResendRecord = {
  phone: string;
  date: string;
  reminder_id?: string;
  type?: string;
  followup_count: number;
  max_followups: number;
  next_run_at: string;
  name: string;
  reminder_title?: string;
};
export type LeaveStatus = 'approved' | 'pending' | 'cancelled';
export type LeaveRecord = {
  id: number;
  phone: string;
  start_date: string;
  end_date: string;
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

export type NotificationStatus = 'QUEUED' | 'SENT' | 'FAILED';
export type WebhookDeliveryStatus = 'PENDING' | 'DELIVERED' | 'FAILED';

export type NotificationRecord = {
  id: string;
  apiKeyId: string | null;
  phone: string;
  externalId: string | null;
  ref: string | null;
  message: string;
  status: NotificationStatus;
  bullJobId: string | null;
  lastError: string | null;
  sentAt: Date | null;
  webhookUrl: string | null;
  webhookStatus: WebhookDeliveryStatus | null;
  webhookAttempts: number;
  webhookLastAt: Date | null;
  webhookLastError: string | null;
  createdAt: Date;
  updatedAt: Date;
};
