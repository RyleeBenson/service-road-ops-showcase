export interface Env {
  DB: D1Database;               // service-road-ops
  EXPLORER: D1Database;         // facility-explorer (team contacts, turnarounds, footprints) — read only here
  ASSETS: Fetcher;
  APP_URL: string;              // https://app.example.com
  MAIL_FROM: string;            // noreply@example.com
  ACS_ENDPOINT: string;         // https://example-acs.canada.communication.azure.com
  AI_ENDPOINT: string;          // https://example-ai.services.ai.azure.com
  AI_OPENAI_ENDPOINT: string;   // https://example-ai.openai.azure.com
  VAPID_PUBLIC_KEY: string;
  // secrets
  ACS_KEY: string;
  AI_KEY: string;
  MAPS_KEY: string;
  VAPID_PRIVATE_JWK: string;
  ADMIN_CONTACT: string;
  // Texts (optional; without either provider, texts are logged, not sent).
  ACS_SMS_FROM?: string;        // Azure: the toll-free number (+18885551234) on an ACS resource in a pay-as-you-go subscription
  ACS_SMS_ENDPOINT?: string;    // that resource's endpoint (defaults to ACS_ENDPOINT)
  ACS_SMS_KEY?: string;         // that resource's access key (defaults to ACS_KEY)
  SMSGATE_USER?: string;        // Android phone gateway (SMS Gateway for Android, sms-gate.app): username and password from the app
  SMSGATE_PASS?: string;
  SMSGATE_URL?: string;         // defaults to https://api.sms-gate.app/3rdparty/v1
  SMSGATE_SIGNING_KEY?: string; // the app's webhook signing key
  SMS_WEBHOOK_KEY?: string;     // shared secret in the Azure Event Grid webhook URL (?key=)
  // Companies created by sign-up approval live in their own Postgres schema (Node/Azure only; see server/env.ts).
  schemaDb?: (schema: string) => D1Database;
  provisionSchema?: (schema: string) => Promise<void>;
  BLOB_SAS_URL?: string;       // optional: Azure Blob container URL + SAS for photos (Canada Central); without it photos stay in Postgres        // mailto: used in VAPID claims
}

export interface User { id: string; email: string; name: string; company: string; phone: string; role: string; is_test?: number; kind?: string; username?: string | null; profile?: string }
