export type Me =
  | { kind: 'admin'; id?: string; email?: string }
  | { kind: 'apiKey'; keyId: string };

export type ApiKey = {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  createdAt: string;
};
