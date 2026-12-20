export type ReminderTarget = 'all_active' | 'custom';
export type ReminderScope = 'organization' | 'personal';
export type ReminderScheduleType = 'once' | 'weekly' | 'monthly';
export type ReminderAckMode = 'any_reply' | 'keyword' | 'none';
export type ReminderFollowupStrategy = 'none' | 'periodic' | 'progressive';

export type Reminder = {
  id: string;
  scope?: ReminderScope;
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
  isActive: boolean;
  participantCount?: number;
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
};

export type ReminderPatchInput = Partial<Omit<ReminderCreateInput, 'id'>>;
