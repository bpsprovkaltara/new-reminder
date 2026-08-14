export type Team = {
  id: string;
  name: string;
  memberCount?: number;
  createdAt?: string;
  updatedAt?: string;
};

export type TeamMember = {
  teamId: string;
  phone: string;
  name: string;
};
