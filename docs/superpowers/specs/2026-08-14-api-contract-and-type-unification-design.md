# Desain Unifikasi Kontrak API dan Tipe Data

## 1. Latar Belakang & Masalah

Hasil audit backend dan frontend `new-reminder` mengidentifikasi beberapa masalah arsitektural terkait kontrak data:
1. **Inkonsistensi Naming Convention API**: Sebagian endpoint mengembalikan `camelCase` (`mapReminderOut`, `mapNotificationOut`), sebagian mengembalikan `snake_case` (`mapUserRow`, `toTeamRecord`), dan sebagian mengembalikan tipe Prisma mentah tanpa mapper (`deliveries`).
2. **Kebocoran Tipe Prisma Mentah**: Endpoint pengiriman (`/api/v1/deliveries`) mengembalikan `Prisma.ReminderDeliveryGetPayload` langsung tanpa mapper pelindung batas.
3. **Ketiadaan Single Source of Truth Tipe**: `packages/shared` saat ini hanya berisi 2 baris konstanta (`APP_NAME`). Frontend (`apps/web`) mendefinisikan ulang tipe secara independen (`UserRow`, `DeliveryItem`, `ReminderRow`, dll.) tanpa sinkronisasi otomatis dengan backend.
4. **Ketiadaan Validasi Skema Respons**: Fastify hanya memvalidasi skema input `body`, tanpa `response schema` yang menjamin bentuk data output saat runtime.

Dokumen ini merinci arsitektur, spesifikasi tipe bersama, refaktor tipe internal domain ke `camelCase` (Pendekatan 2), penambahan mapper eksplisit, integrasi skema respons Fastify, serta rencana migrasi bertahap per-entitas.

---

## 2. Keputusan Arsitektur Utama

1. **Shared Types Package (`@new-reminder/shared`)**:
   - Lokasi: `packages/shared/src/types/` dengan barrel export di `packages/shared/src/index.ts`.
   - Konvensi Penamaan Tipe: *Plain names* (`User`, `Team`, `TeamMember`, `Reminder`, `Delivery`, `Notification`, `Me`, `ApiKey`, `AuditLog`).
   - Konvensi Field: `camelCase` murni untuk semua properti.
   - Representasi Tanggal: `string` format ISO-8601 (`YYYY-MM-DDTHH:mm:ss.sssZ` atau `YYYY-MM-DD`).
   - Format `hariKerja`: `number[]` JSON array (misal `[1, 2, 3, 4, 5]`) sesuai best-practice REST API terstruktur.

2. **Standardisasi Internal Domain Types (Pendekatan 2)**:
   - Seluruh Record/Row types di `apps/api/src/domain/db/types.ts` (`UserRow`, `ReminderDefinition`, `TeamRecord`, `TeamMemberRecord`, `ReminderCompletionRecord`, `AttendanceLogRecord`, `AutoResendRecord`, `LeaveRecord`) diubah field-nya menjadi `camelCase`.
   - Mapper repositori (Prisma ↔ internal) disederhanakan menjadi near-identity karena Prisma Client sudah menggunakan `camelCase`.
   - Seluruh downstream consumer (`scheduler.ts`, `message.controller.ts`, services, queues) diperbarui untuk mengakses properti `camelCase`.
   - String-key cluster `updateUserSetting` di `apps/api/src/domain/db/facades/user.ts` diubah menjadi camelCase (`'reminderPagi'`, `'reminderSore'`, `'hariKerja'`, `'maxFollowups'`, `'isActive'`).

3. **Standardisasi Input Request Body**:
   - Request body pada endpoint POST/PATCH distandardisasi menjadi `camelCase` (`messageTemplate`, `isActive`, `reminderPagi`, `hariKerja`, `maxFollowups`, `teamId`).
   - Frontend diperbarui secara *lockstep* untuk mengirim payload `camelCase`.

4. **Mapper Layer Eksplisit**:
   - Semua mapper API response diletakkan di `apps/api/src/domain/web/mappers.ts` (misal `mapDelivery`, `mapReminder`, `mapUser`, `mapTeam`, `mapNotification`).
   - Mencegah kebocoran Prisma query payload langsung ke output API.

5. **Runtime Response Schema Validation**:
   - Setiap endpoint GET dan mutasi Fastify didefinisikan dengan `schema.response[200]` yang memiliki `additionalProperties: false`.
   - Kesalahan mapper akan memicu HTTP 500 saat pengujian dan tidak membocorkan field yang tidak sah ke client.

---

## 3. Struktur & Spesifikasi Tipe Data Bersama

### 3.1 Struktur Direktori `packages/shared`

```
packages/shared/
├── package.json
├── tsconfig.json
└── src/
    ├── index.ts
    └── types/
        ├── common.ts
        ├── user.ts
        ├── team.ts
        ├── reminder.ts
        ├── delivery.ts
        ├── notification.ts
        ├── auth.ts
        └── audit.ts
```

### 3.2 Definisi Interface Shared Types

#### `types/common.ts`
```typescript
export type PaginatedResponse<T> = {
  items: T[];
  nextCursor: string | null;
};

export type MutationResponse = {
  ok: true;
  id?: string | number;
};
```

#### `types/user.ts`
```typescript
export type Role = 'user' | 'admin';

export type User = {
  phone: string;
  name: string;
  role: Role;
  isActive: boolean;
  reminderPagi: string;
  reminderSore: string;
  hariKerja: number[];
  maxFollowups: number;
};

export type UserCreateInput = {
  phone: string;
  name: string;
  role?: Role;
};

export type UserPatchInput = {
  name?: string;
  role?: Role;
  reminderPagi?: string;
  reminderSore?: string;
  hariKerja?: number[];
  maxFollowups?: number;
  isActive?: boolean;
};
```

#### `types/team.ts`
```typescript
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
```

#### `types/reminder.ts`
```typescript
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
```

#### `types/delivery.ts`
```typescript
export type DeliveryKind = 'INITIAL' | 'FOLLOWUP';
export type DeliveryStatus = 'QUEUED' | 'SENT' | 'FAILED' | 'SKIPPED' | 'EXPIRED';

export type Delivery = {
  id: string;
  phone: string;
  date: string;
  reminderId: string;
  kind: DeliveryKind;
  followupSeq: number | null;
  slotTime: string;
  status: DeliveryStatus;
  bullJobId: string | null;
  lastError: string | null;
  skipReason: string | null;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type DeliveryFailure = {
  id: string;
  phone: string;
  date: string;
  reminderId: string;
  status: DeliveryStatus;
  lastError: string | null;
  skipReason: string | null;
  updatedAt: string;
};
```

#### `types/notification.ts`
```typescript
export type NotificationStatus = 'QUEUED' | 'SENT' | 'FAILED' | 'EXPIRED';

export type Notification = {
  id: string;
  phone: string;
  message: string;
  status: NotificationStatus;
  lastError: string | null;
  sentAt: string | null;
  idempotencyKey: string | null;
  callbackUrl: string | null;
  callbackStatus: string | null;
  callbackAttempts: number;
  callbackedAt: string | null;
  createdAt: string;
  updatedAt: string;
};
```

#### `types/auth.ts`
```typescript
export type AdminAuth = {
  kind: 'admin';
  id?: string;
  email?: string;
};

export type ApiKeyAuth = {
  kind: 'apiKey';
  keyId: string;
};

export type Me = AdminAuth | ApiKeyAuth;

export type ApiKey = {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  createdAt: string;
};
```

#### `types/audit.ts`
```typescript
export type AuditLog = {
  id: string;
  actorAdminId: string | null;
  actorApiKeyId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
};
```

---

## 4. Rencana Migrasi Bertahap (Phasing)

Migrasi dilakukan secara inkremental per entitas. Setiap fase merupakan unit PR terpisah yang mencakup pembaruan tipe shared, penyesuaian domain internal, mapper, skema route, frontend page, dan unit test.

### Phase 1: Deliveries (Risiko Rendah — Entry Ramp)
- **Shared Types**: Tambahkan `Delivery`, `DeliveryFailure`, `PaginatedResponse<Delivery>` di `packages/shared`.
- **Internal Domain**: Tidak ada perubahan (Prisma Client sudah `camelCase`).
- **Mapper Layer**: Buat `mapDelivery` dan `mapDeliveryFailure` di `apps/api/src/domain/web/mappers.ts`.
- **Routes (`apps/api/src/domain/web/routes/deliveries.ts`)**:
  - Bungkus hasil query dengan `items.map(mapDelivery)`.
  - Tambahkan skema respons Fastify 200 untuk `GET /api/v1/deliveries` dan `GET /api/v1/deliveries/failures`.
- **Frontend (`apps/web/src/pages/Deliveries.tsx`)**:
  - Ganti definisi lokal `DeliveryItem` dengan `import type { Delivery } from '@new-reminder/shared'`.
- **Testing**: Tambahkan integration test `test/integration/web-deliveries-contract.test.ts`.

### Phase 2: Reminders (Risiko Sedang)
- **Shared Types**: Tambahkan `Reminder`, `ReminderCreateInput`, `ReminderPatchInput`.
- **Internal Domain (`db/types.ts`)**:
  - Rename properti `ReminderDefinition`: `message_template` → `messageTemplate`, `team_id` → `teamId`, `max_followups` → `maxFollowups`, `is_active` → `isActive`.
- **Repository (`reminder.repository.ts`)**:
  - `mapReminderDefinition` disederhanakan (Prisma camelCase → internal camelCase).
- **Mapper Layer**: Perbarui `mapReminderOut` di `mappers.ts` agar sesuai DTO `Reminder`.
- **Routes (`routes/reminders.ts`)**:
  - Request body schema diubah ke camelCase (`messageTemplate`, `teamId`, `maxFollowups`, `isActive`).
  - Tambahkan response schema Fastify 200.
- **Frontend (`pages/Reminders.tsx`, `pages/ReminderDetail.tsx`)**:
  - Request body JSON.stringify diubah mengirim properti camelCase.
  - Tipe `ReminderRow` diganti dengan import `Reminder` dari shared.
- **Downstream Callers**: Update akses properti di `scheduler.ts`, `message.controller.ts`, `reminder-queue.ts`, `ops.ts`.
- **Testing**: Update fixtures di `test/unit/reminder.repository.test.ts` dan test validasi skema.

### Phase 3: Notifications (Risiko Rendah)
- **Shared Types**: Tambahkan `Notification` di `packages/shared`.
- **Mapper Layer**: `mapNotificationOut` diselaraskan dengan tipe `Notification`.
- **Routes (`routes/notifications.ts`)**:
  - Tambahkan response schema Fastify 200 untuk GET list dan GET single.
- **Frontend**: Tidak ada (dashboard tidak mengonsumsi endpoint notifikasi).
- **Testing**: Tambahkan integration test kontrak notifikasi.

### Phase 4: Teams (Risiko Sedang)
- **Shared Types**: Tambahkan `Team`, `TeamMember`.
- **Internal Domain (`db/types.ts`)**:
  - Rename `TeamRecord`: `member_count` → `memberCount`, `created_at` → `createdAt`, `updated_at` → `updatedAt`.
  - Rename `TeamMemberRecord`: `team_id` → `teamId`.
- **Repository (`team.repository.ts`)**:
  - `toTeamRecord` dan `listTeamMembers` menghasilkan properti camelCase.
- **Mapper Layer**: Buat `mapTeam` dan `mapTeamMember`.
- **Routes (`routes/teams.ts`)**:
  - Tambahkan response schema Fastify 200.
- **Frontend (`pages/Teams.tsx`, `pages/TeamDetail.tsx`)**:
  - Ganti akses `team.member_count` → `team.memberCount`, `team.created_at` → `team.createdAt`.
  - Ganti tipe lokal dengan import dari shared.
- **Testing**: Update unit test fixtures tim.

### Phase 5: Users (Risiko Tinggi — Paling Kompleks)
- **Shared Types**: Tambahkan `User`, `UserCreateInput`, `UserPatchInput`.
- **Internal Domain (`db/types.ts`)**:
  - Rename `UserRow`: `is_active` → `isActive`, `reminder_pagi` → `reminderPagi`, `reminder_sore` → `reminderSore`, `hari_kerja` → `hariKerja`, `max_followups` → `maxFollowups`.
- **Repository (`user.repository.ts`)**:
  - `mapUserRow` disederhanakan; `hariKerja` dikonversi ke JSON array `number[]`.
- **Facade (`db/facades/user.ts`)**:
  - Refaktor string-key cluster `updateUserSetting`: union type `'reminderPagi' | 'reminderSore' | 'hariKerja' | 'maxFollowups' | 'isActive'`, mapping ke Prisma field menjadi direct mapping.
- **Routes (`routes/users.ts`)**:
  - Request body schema POST & PATCH diubah ke `camelCase` (`reminderPagi`, `reminderSore`, `hariKerja`, `maxFollowups`, `isActive`).
  - Tambahkan response schema Fastify 200.
- **Frontend (`pages/Users.tsx`, `pages/TeamDetail.tsx`)**:
  - Ganti `u.is_active` → `u.isActive`, `u.reminder_pagi` → `u.reminderPagi`, `u.hari_kerja` → `u.hariKerja`, dll.
  - Form submit/PATCH payload diubah ke properti camelCase.
- **Downstream Callers**:
  - Update `scheduler.ts` (`user.isActive`, `user.maxFollowups`, `user.hariKerja`).
  - Update `message.controller.ts` (pemanggilan `updateUserSetting`, pembacaan properti user).
  - Update `reminder-eligibility.service.ts`.
- **Testing**: Update unit test fixtures di `test/unit/user.repository.test.ts` dan test integrasi.

### Phase 6: Internal Domain Records Lainnya (Leave, AutoResend, Completion)
- **Internal Domain (`db/types.ts`)**:
  - Rename `AutoResendRecord`: `reminder_id` → `reminderId`, `followup_count` → `followupCount`, `max_followups` → `maxFollowups`, `next_run_at` → `nextRunAt`, `reminder_title` → `reminderTitle`.
  - Rename `ReminderCompletionRecord`: `reminder_id` → `reminderId`, `confirmed_at` → `confirmedAt`.
  - Rename `AttendanceLogRecord`: `confirmed_at` → `confirmedAt`.
  - Rename `LeaveRecord`: `start_date` → `startDate`, `end_date` → `endDate`.
- **Repositories & Facades**:
  - `auto-resend.repository.ts`, `leave.repository.ts`, `reminder.repository.ts`, `db/facades/reminder.ts` disederhanakan ke properti camelCase.
- **Routes & Frontend**:
  - `routes/leaves.ts` dan `pages/Leaves.tsx`: `leave.startDate`, `leave.endDate`.
- **Downstream Callers**:
  - `scheduler.ts` (auto-resend processor, completion checking).
  - `message.controller.ts` (leave approval/listing, quick-reply confirmation checking).
  - `followup-message.service.ts`.
- **Testing**: Update fixtures di `test/followup-message.service.test.ts`, `test/unit/scheduler-team.test.ts`, `test/unit/quick-reply.service.test.ts`.

---

## 5. Strategi Pengujian & Verifikasi

Setiap fase wajib melalui verifikasi bertingkat:

1. **Lapis 1: Typecheck & Linter**:
   - Backend: `pnpm --filter api run lint` (`tsc --noEmit`).
   - Frontend: `pnpm --filter web run typecheck` dan `pnpm --filter web run lint`.
2. **Lapis 2: Unit Test**:
   - Menjalankan test unit backend terkait: `node --import tsx --test test/unit/<entity>.test.ts`.
   - Menjalankan test unit frontend: `pnpm --filter web run test`.
3. **Lapis 3: Contract Integration Test**:
   - Menambahkan file `test/integration/web-<entity>-contract.test.ts` untuk memastikan payload response berformat `camelCase` dan tidak membocorkan properti `snake_case`.
4. **Lapis 4: Full Suite & Build**:
   - `pnpm test` (seluruh suite test backend).
   - `pnpm --filter api run build` dan `pnpm --filter web run build`.
   - `git diff --check` bersih dari trailing whitespace.

---

## 6. Definition of Done (DoD)

1. Semua tipe kontrak API terdefinisi di `packages/shared/src/types/` dan diekspor melalui `packages/shared/src/index.ts`.
2. Tidak ada lagi properti `snake_case` pada response maupun request body di seluruh endpoint `/api/v1/*`.
3. Seluruh Record/Row types di `apps/api/src/domain/db/types.ts` menggunakan properti `camelCase`.
4. Seluruh endpoint GET memiliki `response schema` Fastify dengan `additionalProperties: false`.
5. Frontend mengimpor tipe bersama dari `@new-reminder/shared` dan tidak mendefinisikan duplikat interface entitas API.
6. Seluruh test suite (`pnpm test`, `pnpm --filter web run test`) dan typecheck (`pnpm --filter api run lint`, `pnpm --filter web run typecheck`) lulus 100%.
7. Dokumentasi API di `docs/api.md` diperbarui mencerminkan kontrak camelCase murni.
