export type PaginatedResponse<T> = {
  items: T[];
  nextCursor: string | null;
};

export type MutationResponse = {
  ok: true;
  id?: string | number;
};
