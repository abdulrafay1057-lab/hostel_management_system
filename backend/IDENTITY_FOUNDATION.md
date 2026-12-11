# Canonical Identity Foundation (C.3.6.2)

This document describes canonical identity primitives, C.3.6.3 writer integration, and the C.3.6.4 verified application reservation lifecycle. The controlled migration and database-backed startup gate are documented in [IDENTITY_MIGRATION.md](IDENTITY_MIGRATION.md). Automatic Mongoose index creation remains disabled.

## Canonical keys

`utils/canonicalIdentity.js` defines separate registration-number, email, academic-session, and application identity/session key functions. Registration numbers and emails are Unicode NFKC-normalized, trimmed, and lowercased. Existing display values remain available in their original Student/application fields. Registration values are limited to 100 Unicode code points; email values are limited to 254 and validated using the project's established address shape. Email dots and plus-addressing are preserved; provider-specific alias rewriting is not performed. Academic sessions reuse the approved `Fall YYYY` / `Spring YYYY` normalizer. Application keys are JSON arrays of the two canonical components, avoiding ambiguous delimiter concatenation.

## IdentityClaim ownership and lifecycle

Claims use `kind`, `normalizedValue`, `ownerType`, `ownerId`, optional `linkedUserId`, and `state` (`reserved` or `released`). Allowed combinations are:

| Kind | Owner | Lifecycle |
| --- | --- | --- |
| `student_registration` | Student | Permanently `reserved`; a previous key becomes an audited alias. |
| `email` | Student or independent User | `reserved`; authorized replacement releases the old claim with actor, time, and reason metadata. |
| `verified_application` | HostelApplication | `reserved` after institutional verification; only the separately authorized correction workflow may release it. |

A Student-owned email claim may reference only its legitimately linked Student User. The service checks the Student/User relationship and matching canonical email; equal strings alone are insufficient. A User with `studentId` cannot get an independent User-owned email claim. Disabled Users and archived Students do not cause their claims to expire. Released history is retained. No TTL index, public claim API, general claim deletion, or unrestricted ownership transfer is provided. Mongoose mutation hooks allow only narrow linkage, alias, email replacement, and verified-application correction release transitions. The latter requires the exact application owner, normalized key, reserved state, correction reason, actor, and timestamp.

Every mutation in `utils/identityClaims.js` requires an active caller-owned transaction session. The service does not start nested transactions. A caller must use one transaction for its Student/User/Application change, identity claim changes, and required Activity records; return success only after that transaction commits. Callers remain responsible for authorization and required Activity logging. Duplicate-key errors become a generic 409 ownership conflict without disclosing another owner's details; other database/transaction errors become a sanitized 500 domain failure.

Writer integrations must require these Activity events in the same transaction: `identity.registration.claim` (including alias retention), `identity.email.claim` / `identity.email.replace`, and `identity.application.verify.claim`. Events should identify the actor, role, resource type/ID, operation, and outcome; an alias event should record that the prior key was retained. Do not put raw registration numbers, email values, passwords, tokens, claim documents, or request bodies in Activity text or metadata.

## Declared indexes (not created here)

`IdentityClaim` declares these indexes, all with simple collation for exact canonical-key equality:

1. `{ kind: 1, normalizedValue: 1 }`, unique, partial `{ state: 'reserved' }`: one reserved owner per canonical key. Registration aliases, archived Student claims, disabled User claims, and verified terminal application claims remain reserved and therefore participate.
2. `{ kind: 1, ownerType: 1, ownerId: 1 }`, unique, partial `{ state: 'reserved', kind: { $in: ['email', 'verified_application'] } }`: at most one current email per owner and one verified identity reservation per application. Registration owners may retain multiple permanent aliases.
3. `{ ownerType: 1, ownerId: 1, kind: 1, createdAt: -1 }`: owner history lookup.
4. `{ kind: 1, normalizedValue: 1, state: 1, createdAt: -1 }`: claim-key history.
5. `{ linkedUserId: 1, kind: 1, state: 1 }`, partial `{ linkedUserId: { $type: 'objectId' } }`: linked Student User lookup.

The Student canonical key index is `{ registrationNumberKey: 1 }`, unique and partial `{ registrationNumberKey: { $type: 'string' } }`, with simple collation. The partial filter allows legacy Student documents without a key to remain readable while controlled migration is pending. Existing raw registration-number and email indexes are retained. C.3.6.5 startup readiness requires this index and all declared IdentityClaim indexes. This implementation does not execute any physical index operation.

## Transitional Student schema

New Students and documents whose registration number/key is explicitly changed derive `registrationNumberKey` from the shared normalizer. Ordinary unrelated saves do not backfill or rewrite existing records. The partial unique index remains a model declaration; only the explicitly confirmed `migrate:identity` CLI may prepare it after duplicate-aware preflight. Startup verifies the resulting keys, claims, and index definitions and stays closed on unresolved institutional identity conflicts.

## Application reservation transition

Unverified public submissions do not reserve registration/session identities. Admin, Warden, or Office Staff verification of an Under Review application acquires the canonical verified identity/session claim with verification metadata and required Activity in the same transaction. The unique reserved-key claim index arbitrates conflicts; a conflict leaves the existing owner untouched and the second application Under Review for Admin investigation. Same-owner repeat verification is idempotent. The claim remains reserved after approval or rejection; an unverified rejection acquires no claim.

`POST /api/applications/:id/correct-verification` is authenticated Admin-only and requires explicit erroneous-verification confirmation, a 3–500 character correction reason, and 3–300 character fresh non-sensitive institutional evidence. The operation releases only the claim owned by the exact application, retains claim and verification history, and records required Activity in the same transaction. Under Review applications have current verification invalidated and must be verified again. Rejected applications keep terminal status, decision, rejection reason, original verifier metadata, Student link, and credentials. Approved applications are not correctable through this endpoint; Student identity or ownership remediation requires a separately authorized procedure. No terminal application reopens, claim transfers, or credential recovery correction is permitted.

The old unconditional unique application indexes `{ registrationNumber: 1, academicSession: 1 }` and `{ registrationNumberKey: 1, academicSessionKey: 1 }` are replaced in source with nonunique lookup indexes. Unique reference and access-secret hash indexes remain, as do nonunique status/submittedAt and Student-link indexes. Application readiness verifies all six application definitions, both partial unique verified-claim reservation indexes (including exact partial filters and simple collation), and absence of the two obsolete unconditional unique indexes. The controlled CLI inspects legacy data, verifies reserved-claim uniqueness before transitioning the two exact old indexes, and requires isolated replica-set rehearsal. The feature remains disabled unless independently approved and configured.

## Required writer integrations

C.3.6.3 integrates claim changes transactionally into Student create/update/archive, public registration-code account linking, institutional account creation, Admin provisioning, approved application onboarding, and development seeding where enabled. Student archival and account disabling retain claims. Before changing a Student registration value, the writer retains the persisted prior value as an audited alias in the same transaction; it may then write the new canonical key. Email change releases the old claim only in the same transaction that successfully updates the owner and acquires the replacement. Existing data is not backfilled by ordinary request traffic. No caller should log raw secrets, full request bodies, or unnecessary personal data in Activity. C.3.6.5 migration and physical index verification remain prerequisites to opening the application feature gate; HMS-032 cross-collection Student/User uniqueness remains a separate activation blocker until its approved remediation is complete.

## C.3.6.3 writer integration and transition gate

Student creation, operational registration/email changes, linked Student email changes, Student archival, registration-code account linking/issuance, login ownership verification, institutional account creation/disabling, controlled Admin provisioning, verified application approval, and development sample seeding now consult the shared claims service. Mutating claim operations remain inside each caller's existing MongoDB transaction and required Activity events use that same session. Student archive and institutional disable retain current claims; unlinking/disablement does not make an email available to a different owner. The historical Student User link remains stored on the Student-owned claim after archive, while the User is disabled and unlinked; authentication rejects the disabled account before claim verification.

The process-local identity readiness gate starts closed. Startup opens it only after a read-only database verification confirms migration completion metadata, required core/identity/application indexes, canonical identity ownership, retained links, and application claim consistency. No caller can open it with a receipt or environment flag. `APPLICATIONS_ENABLED=true` cannot bypass that gate. Startup never migrates data or creates indexes. The Admin CLI and development seeder independently establish the same database-backed identity readiness in their own process before identity-aware writes.

Legacy User email values are not rewritten during login. Login normalizes supplied input and looks up the canonical email; a legacy record stored in a different noncanonical form requires explicit migration review and may not authenticate through an alternate-owner claim. Ordinary requests never backfill missing Student registration keys or identity claims. Missing or inconsistent ownership fails closed.

## Server-side authentication sessions

New login and Student-registration JWTs remain Bearer tokens with a seven-day absolute expiry, but now include a cryptographically random session capability. MongoDB stores only its SHA-256 hash in `AuthSession`; legacy JWTs without this claim are rejected and require sign-in again. Each authenticated request atomically advances `lastActivityAt` only while the session is unrevoked, before its absolute expiry, and within the 30-minute inactivity window. The update is monotonic and cannot revive an expired or revoked session. Separate session records permit concurrent sign-ins.

`POST /api/auth/logout` revokes the presented session and is safe to repeat. Disabling a managed account or archiving its linked Student revokes all active sessions in the same transaction as the account state change. Login and disable operations also write the same User fence, so a concurrent login cannot leave a usable session after a disable commits. Requests already authorized before revocation may finish; later requests fail authentication. Successful session issuance, login, and logout require Activity writes in their transaction. Failed credentials use the existing login rate limit and emit only a generic event; attempted email, password, JWT and raw session capability are never recorded. Audit/storage failures fail closed. Sessions and authentication Activities have no TTL or automatic deletion.

Startup requires the additive AuthSession indexes `{ sessionIdHash: 1 }` (unique) and `{ userId: 1, revokedAt: 1, lastActivityAt: -1 }` (non-unique). They are included in guarded housing index preparation and global database readiness; ordinary startup does not create indexes. This adds two required indexes without adding AuthSession records to the completed housing or identity migration business inventories or changing existing migration metadata.

Activity messages contain only operation metadata and resource IDs; system actions use `actorType: system` and an explicit actor name, never a fabricated User. Claim database errors abort the caller transaction. Unique-index conflicts return generic ownership conflicts; schema middleware remains a Mongoose protection and does not prevent direct database writes.
