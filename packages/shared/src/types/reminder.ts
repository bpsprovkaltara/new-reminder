export type ReminderTarget = 'all_active' | 'custom';
export type ReminderScope = 'organization' | 'personal';
export type ReminderScheduleType = 'once' | 'weekly' | 'monthly';
export type ReminderAckMode = 'any_reply' | 'keyword' | 'none';
export type ReminderFollowupStrategy = 'none' | 'periodic' | 'progressive';

export type ReminderDeliveryHealth = {
  sent: number;
  failed: number;
  skipped: number;
  expired: number;
  completed: number;
};

export type Reminder = {
  id: string;
  scope?: ReminderScope;
  ownerPhone?: string | null;
  ownerName?: string | null;
  title: string;
  time: string;
  scheduleType: ReminderScheduleType;
  onceDate: string | null;
  monthlyDayRule: string | null;
  days: number[];
  messageTemplate: string;
  followupTemplate: string | null;
  confirmedTemplate: string | null;
  ackMode: ReminderAckMode | null;
  ackKeywords: string[] | null;
  followupStrategy: ReminderFollowupStrategy | null;
  followupIntervalMinutes: number | null;
  followupIntervals: number[] | null;
  target: ReminderTarget;
  maxFollowups: number;
  respectHolidays: boolean;
  respectWorkingDays: boolean;
  respectMute: boolean;
  unansweredStreak?: number;
  autoPausedAt?: string | null;
  isActive: boolean;
  botId?: string | null;
  botName?: string | null;
  participantCount?: number;
  deliverySummary?: ReminderDeliveryHealth;
};

export type ReminderCreateInput = {
  id: string;
  scope?: ReminderScope;
  title: string;
  time: string;
  scheduleType?: ReminderScheduleType;
  onceDate?: string | null;
  monthlyDayRule?: string | null;
  days?: number[];
  messageTemplate: string;
  followupTemplate?: string | null;
  confirmedTemplate?: string | null;
  ackMode?: ReminderAckMode | null;
  ackKeywords?: string[] | null;
  followupStrategy?: ReminderFollowupStrategy | null;
  followupIntervalMinutes?: number | null;
  followupIntervals?: number[] | null;
  target: ReminderTarget;
  maxFollowups?: number;
  respectHolidays?: boolean;
  respectWorkingDays?: boolean;
  respectMute?: boolean;
  isActive?: boolean;
  botId?: string;
};

export type ReminderPatchInput = Partial<Omit<ReminderCreateInput, 'id'>>;
