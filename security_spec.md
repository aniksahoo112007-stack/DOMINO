# DOMINO Firestore Security Specification

## Data Invariants
1. Every top-level workspace belongs to exactly one verified authenticated owner (`ownerId == request.auth.uid`), and `ownerId` + `createdAt` are immutable after creation.
2. User preference documents (`/users/{userId}`) are strictly readable and writable only by `userId == request.auth.uid`; no cross-user reads or lists are permitted.
3. Subcollections (`/workspaces/{workspaceId}/snapshots/{snapshotId}`, `analysisRuns`, `auditEvents`) enforce the Master Gate: parent `/workspaces/{workspaceId}` must exist and have `ownerId == request.auth.uid`.
4. All string fields enforce `.size()` bounds, all array fields enforce `.size() <= MAX` bounds, and all IDs match `^[a-zA-Z0-9_-]+$`.
5. Timestamps (`createdAt`, `updatedAt`) are strictly validated against `request.time`.
6. Analysis runs and audit events are append-only (no client mutation after creation).

## Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated Workspace Read**: `GET /workspaces/ws_1` with `auth == null`.
2. **Cross-Tenant Workspace Read**: `GET /workspaces/ws_1` where `auth.uid != resource.data.ownerId`.
3. **Unverified Email Write**: `CREATE /workspaces/ws_2` where `auth.token.email_verified == false`.
4. **Owner Spoofing**: `CREATE /workspaces/ws_2` with `ownerId: "victim_uid"`.
5. **Shadow Field Injection**: `CREATE /workspaces/ws_2` including unauthorized key `isAdmin: true`.
6. **ID Poisoning**: `CREATE /workspaces/bad..id$2000chars` failing `isValidId()`.
7. **Owner Mutation**: `UPDATE /workspaces/ws_1` attempting to change `ownerId`.
8. **Backdated Timestamp**: `CREATE /workspaces/ws_2` with client-forged `createdAt != request.time`.
9. **Oversized Entity Array (Denial of Wallet)**: `UPDATE /workspaces/ws_1/snapshots/current` with 300 entities (`> 250`).
10. **Subcollection Orphan Write**: `CREATE /workspaces/nonexistent/snapshots/current` when parent workspace does not exist.
11. **Audit Log Tampering**: `UPDATE /workspaces/ws_1/auditEvents/aud_1` attempting to alter audit history.
12. **Blanket User List Scraping**: `LIST /users` attempting to enumerate other accounts.
