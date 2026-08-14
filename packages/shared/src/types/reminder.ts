export type ReminderTarget = 'all_active' | 'team' | 'custom';

export type Reminder = {
  id: string;
  title: string;
  time: string;
  days: number[];
  messageTemplate: string;
  target: ReminderTarget;
  teamId: string | null;
  maxFollowups: number;
  isActive: boolean;
  participantCount?: number;
};

export type ReminderCreateInput = {
  id: string;
  title: string;
  time: string;
  days: number[];
  messageTemplate: string;
  target: ReminderTarget;
  teamId?: string | null;
  maxFollowups?: number;
  isActive?: boolean;
};

export type ReminderPatchInput = Partial<Omit<ReminderCreateInput, 'id'>>;
