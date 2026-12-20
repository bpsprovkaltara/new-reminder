export type Me =
  | { kind: 'admin'; id?: string; email?: string }
  | { kind: 'apiKey'; keyId: string };

export type ApiKey = {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  appCode: string | null;
  appLabel: string | null;
  defaultCallbackUrl: string | null;
  hasWebhookSecret: boolean;
  webhookSecretUpdatedAt: string | null;
  createdAt: string;
};
