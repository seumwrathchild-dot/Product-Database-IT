# Security Specification — Product Database (IT) Firestore Rules

## 1. Data Invariants

1. **Strict Owner Isolation (PII Protection)**: Every document lives under `/users/{userId}` and is readable/writable strictly by the verified authenticated user whose `request.auth.uid == userId` and `request.auth.token.email_verified == true`.
2. **Parent Existence Master Gate**: Subcollection documents under `/users/{userId}/workspace/*` and `/users/{userId}/releaseDates/{modelKey}` require the parent `/users/{userId}` profile document to exist with `ownerId == request.auth.uid`.
3. **Immutable Ownership & Creation Timestamps**: `ownerId` and `createdAt` can never be altered on update; `createdAt == request.time` on create and `updatedAt == request.time` on both create and update.
4. **Strict Key & Type Enforcement**: Every write must pass a dedicated `isValid*()` helper checking exact required/allowed keys (`hasAll` + `hasOnly`), field types, string `.size()` limits, bounded list sizes, and URL/date regex patterns synchronized with `firebase-blueprint.json`.
5. **Action-Scoped Updates**: Every `allow update` evaluates `isValid*()` first and constrains changed fields via `incoming().diff(existing()).affectedKeys().hasOnly(...)`.
6. **Path ID Hardening**: Single-document operations validate path IDs with `isValidId()` (`<= 128` chars, `^[a-zA-Z0-9_\-]+$`).
7. **Secure List Queries**: `allow list` on `/users/{userId}/releaseDates` enforces `resource.data.ownerId == request.auth.uid` and parent verification rather than delegating filtering to the client.

## 2. The "Dirty Dozen" Adversarial Payloads

All 12 payloads below MUST fail with `PERMISSION_DENIED`:

1. **Unauthenticated Profile Read**: Anonymous client calls `get(/users/uid_alice)`.
2. **Cross-User PII Read**: Signed-in `uid_bob` calls `get(/users/uid_alice)`.
3. **Unverified Email Write**: Signed-in `uid_alice` with `email_verified: false` tries to create `/users/uid_alice`.
4. **Identity Spoofing on Create**: `uid_alice` tries to create `/users/uid_alice` with `ownerId: "uid_bob"`.
5. **Shadow / Ghost Field Injection**: `uid_alice` creates `/users/uid_alice` including extra `"isAdmin": true`.
6. **Forged Client Timestamp**: `uid_alice` creates `/users/uid_alice` with a hardcoded past `createdAt` instead of `request.time`.
7. **Immutable Field Mutation**: `uid_alice` updates `/users/uid_alice` attempting to alter `createdAt` or `ownerId`.
8. **Orphaned Subcollection Write**: `uid_alice` creates `/users/uid_alice/workspace/meta` when parent `/users/uid_alice` does not exist.
9. **Unsafe Drive Link Protocol (XSS/SSRF)**: `uid_alice` writes `repairDriveUrl: "javascript:alert(1)"` or `"http://169.254.169.254/latest"` to `/users/uid_alice/workspace/links`.
10. **Oversized String / Resource Poisoning**: `uid_alice` writes a 1,500-char `model` string to `/users/uid_alice/releaseDates/m1`.
11. **Oversized Array / Type Poisoning**: `uid_alice` writes `products: [12345]` or >100 items into `/users/uid_alice/workspace/workflow`.
12. **Invalid Path ID / Malformed Release Date**: `uid_alice` creates `/users/uid_alice/releaseDates/bad..id!` or sets `releaseDate: "not-a-date"`.
