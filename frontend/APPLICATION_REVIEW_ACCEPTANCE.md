# Application Review Browser Acceptance

This checklist is for a later browser acceptance session using synthetic applications and an explicitly approved, isolated environment. It does not enable the application feature or authorize production application traffic. The backend application feature remains controlled by its existing server-side feature flag and readiness gates.

## Evidence and safe test data

Record each scenario as **not run**, **pass**, **fail**, or **blocked**, with the date, build identifier, role used, and a sanitized observation. Source review and mocked tests are not browser acceptance. Do not mark a scenario passed until it has been exercised in the approved browser environment. No real applicant records or secrets may be used in screenshots, recordings, browser logs, or test notes.

Prepare synthetic records in an isolated environment only:

- One enabled account for each supported role: Admin, Warden, Office Staff, Security Staff, University Management, Student, and legacy Staff. Include one disabled institutional account for sign-in denial checks.
- Applications representing Pending, Under Review/unverified, Under Review/verified, Under Review/corrected, Rejected/unverified, Rejected/verified, and Approved states. Include a verified identity conflict and both an eligible and archived Student for the existing-Student approval choice.
- Synthetic applicant names, email addresses, phone values, registration numbers, academic sessions, internal notes, verification evidence, and decision reasons. Do not place passwords, access secrets, or private identifiers in the fixture export.
- Confirm the application feature flag and required identity/index readiness are explicitly enabled only in this isolated environment. A disabled or unready service is expected to return a clear unavailable state, not an empty queue.

## Institutional role and account checks

| Role | Expected application access | Expected other access |
| --- | --- | --- |
| Admin | Queue, review, verification, decisions, credential recovery and verification correction | Institutional account administration, activity and reports according to the existing role policy |
| Warden | Queue, review, verification and decisions; no recovery or correction | Authorized daily housing and Student operations; no account administration, activity or reports |
| Office Staff | Queue, review notes and verification; no decisions, recovery or correction | Authorized office workflows; no account administration, activity or reports |
| Legacy Staff | No application route, navigation item, request or application data | Existing daily operational workflows only |
| Student | No reviewer application data or controls | Own permitted self-service data only |
| Security Staff / University Management | No application or operational resident data in this milestone | Restricted landing page only |

- Verify each role's navigation and direct hash route. A denied route must not render protected content while auth initializes or after a role change. A signed-out user must reach Login for protected routes; public Apply and Track must remain accessible.
- As Admin, create one account for each provisionable institutional role using the exact allowed fields. Confirm the list shows only managed institutional/legacy Staff accounts and excludes credential fields. Disable a synthetic Staff account; confirm the confirmation/loading state prevents duplicate actions and the refreshed list shows Disabled. Confirm non-Admins cannot load or act on account administration routes.
- Confirm account API failures, malformed successful responses, and unavailable service states render as errors rather than an empty account list. Confirm failed operations do not claim success.
- Verify Student collection requests are made only by authorized operational roles. Student, Security Staff, and University Management sessions must not request the full Student collection.

## Authentication, public routes, and session checks

- Open public Apply and Track while signed out and while signed in. Confirm public requests do not attach the HMS Authorization header, tracking credentials remain only in the POST body, and public-route navigation does not clear the existing HMS session.
- Submit once, record the one-time receipt only in the isolated run, then verify explicit copy, acknowledgement-based dismissal, and clearing on navigation/unmount. Confirm the receipt and applicant access secret never appear in storage, route text, logs, ordinary reviewer responses, or automatic downloads.
- Reproduce the delayed 401 sequence covered by the frontend session test: request with token A, replace the session with token B, then return A's 401. B must remain active. Confirm a current-token 401 invalidates its own session once, while 403, 409, 429, 500/503 and network failures do not incorrectly log out the user.
- Confirm a disabled account is rejected on the next authenticated request. Do not interpret an already-rendered page as evidence that an old token remains valid.

## Application lifecycle and readiness checks

The application lifecycle, recovery, correction, pagination, conflict, and stale-state procedures below form the detailed feature scenarios. For each, record the expected persisted result using sanitized synthetic identifiers. No real MongoDB integration test or browser workflow is executed by this document.

- When the service flag is disabled or identity/index readiness is unavailable, verify submission, tracking, and reviewer requests display the returned unavailable condition without implying a valid empty result. Restore readiness only through the separately approved operational procedure.
- Use the seven application states listed above to check eligible actions, terminal-state restrictions, refresh behavior, and safe errors. After a successful action followed by a failed detail refresh, the action remains reported as successful, the stale warning remains visible, and conflicting mutation controls stay disabled until an authoritative refresh succeeds.
- Simulate a detail request still pending while changing application route or role. The old response must not replace the current detail or expose Admin-only credential controls. Escape and close actions during pending mutations must not release the mutation lock; a confirmed recovery receipt for the currently authorized record must remain available after the dialog closes.
- Verify queue pagination and filters against backend-provided `page`, `limit`, `total`, and `pages`; test empty pages and a failed/malformed response. Never infer a global count from the visible page.

## Accessibility and responsive checks

- Use keyboard-only navigation through the public forms, filters, queue, details, confirmation dialogs, credential receipt, retry actions, and account management. Confirm visible focus, associated labels and validation messages, predictable tab order, dialog dismissal behavior, and that pending mutations cannot be submitted twice.
- At narrow mobile and desktop widths, verify forms and action groups remain usable, tables scroll without hiding the only route to an action, long references/evidence/notes wrap, and status/verification meaning is conveyed by text as well as color.
- Confirm loading and errors are announced through the existing status/alert semantics, retry controls are reachable, and no secret is placed in an accessible label or announcement unexpectedly.
- Browser rendering, assistive-technology behavior, focus trapping, and mobile layout remain pending manual verification; source inspection and Node-based tests do not prove them.

## Role and routing checks

- Sign in as Admin and confirm Applications appears in navigation; open the queue and a detail route directly.
- Repeat as Warden. Confirm review, verification, approval, and rejection controls match the application state.
- Repeat as Office Staff. Confirm queue, review notes, and identity verification are available, while approval and rejection are absent.
- Sign in as legacy Staff, Student, Security Staff, and University Management. Confirm the Applications navigation entry is absent and direct `#/applications` and `#/applications/<id>` navigation is redirected or denied without showing application data.
- Sign out and confirm protected application routes show Login. Confirm public `#/apply` and `#/track-application` remain public.

## Queue and detail checks

- Verify server page information, status filtering, Fall/Spring academic-session filtering, clear filters, empty results, loading, retry, and service-error states.
- Confirm the queue does not claim global totals beyond the backend-provided total and current page.
- Open an application and confirm the authorized reviewer details, internal notes, verification history, decision metadata, and linked Student ID are displayed as plain text.
- Confirm the application access secret and stored credential hash never appear in the reviewer UI, browser storage, or console.
- Force an unavailable or malformed response and confirm it is presented as an error, not an empty queue. If detail refresh fails after data loaded, confirm the screen labels the displayed detail as potentially stale and offers retry.

## Review and verification checks

- Start review only from Pending. Confirm no direct decision action is offered from Pending.
- Add an internal note within 1–1000 characters. Confirm it is labeled internal, the field clears only after confirmed success, and the persisted note and timestamp appear after refresh.
- Attempt a blank/oversized note and verify client feedback. Confirm the backend remains authoritative.
- Record verification only after checking an independent institutional source. Confirm the checkbox is not preselected, evidence is explicitly entered, and no upload or automatic identity match is offered.
- Confirm corrected verification requires fresh evidence and blocks approval until the backend returns current verified metadata.
- In a controlled synthetic conflict, verify the UI gives sanitized investigation guidance, refreshes authoritative state, and does not retry, transfer, release, or merge identity claims.

## Decision and synchronization checks

- Approve only an Under Review application with current verification. Test both explicit modes: create a Student (no `studentId` in the request) and link an explicitly selected, non-archived Student (canonical ObjectId only).
- Confirm no Student is preselected or automatically matched by name, email, or registration number. Confirm archived Students are excluded and the backend's identity checks remain authoritative.
- Confirm the approval dialog explains that it does not create a User account, issue a registration code, or assign housing, and that the decision is terminal.
- Reject an Under Review application both before and after verification. Confirm an applicant-visible reason and explicit confirmation are required, rejection remains terminal, and verified claims are not automatically released.
- Simulate a decision conflict or uncertain service response. Confirm no automatic retry occurs, the action outcome is described cautiously, and a manual refresh is available.
- After approval, verify application details refresh and the authorized Student collection refreshes. If that follow-up refresh fails, confirm the successful approval is still shown as successful with a separate Student-list refresh warning.

Record browser results separately from automated unit/API tests. Do not use real applicant data in screenshots or test accounts.

## Admin credential recovery

- Confirm only Admin sees the Recover Applicant access control. Warden and Office Staff may review applications but must not see it or invoke it; verify the backend still rejects non-Admin requests.
- Open recovery and confirm identity, applicant-to-application match, and final credential replacement checkboxes all start unchecked. Evidence must be entered separately and is limited to non-sensitive text; no document upload or automatic evidence is offered.
- Confirm the form warns that a previously known secret is not identity proof, successful recovery invalidates the prior secret, and recovery does not alter application identity, verification ownership, decision, or Student linkage.
- Test successful recovery on a synthetic terminal application. Confirm the receipt appears only after a validated success response and shows the application reference and one-time secret. Confirm nothing copies automatically and explicit Copy is the only clipboard action.
- Confirm receipt dismissal requires acknowledgement, then clears the secret. Confirm it is not automatically retrievable again. Do not use screenshots, browser storage, URLs, logs, email drafts, or notes to retain the secret.
- With the receipt visible, attempt hash navigation, logout, application change, and browser navigation. Confirm the UI warns where supported, canceling navigation keeps the receipt, and leaving/unmounting clears it.
- Simulate a network interruption, malformed response, 409, 429, 500, and 503. Confirm no guessed or old secret is shown, no automatic retry occurs, session state is retained except for normal 401 handling, and uncertain outcomes require fresh independent claimant verification before another attempt.
- Simulate a successful recovery followed by a failed detail refresh. Confirm the one-time receipt remains visible and a separate refresh warning is offered.

## Verification correction

- Confirm only Admin can open or invoke correction. It is offered only for Under Review or Rejected applications with current verified metadata and fewer than 50 history entries. Confirm Pending, unverified, already corrected, Approved, and history-limit cases are blocked.
- Confirm the previous-verification-erroneous checkbox starts unchecked, correction reason and fresh evidence are separate bounded fields, and neither is prefilled. Confirm invalid evidence and sensitive values are rejected before submission.
- Correct a synthetic Under Review verification and confirm the backend-provided corrected state/history is shown, approval remains unavailable, and fresh independent verification is required before approval.
- Correct a synthetic Rejected verification and confirm the Rejected decision, decision metadata, reason, and Student linkage remain unchanged and terminal.
- Confirm the explanation states that correction releases only the erroneous reservation and does not edit identity, transfer ownership, verify another application, or modify Student accounts, housing, or credentials.
- Simulate conflicts and service errors. Confirm authoritative details refresh where appropriate, no automatic retry or ownership transfer occurs, and a successful correction remains distinguished from a failed follow-up refresh.

Automated frontend tests exercise the role/state policy helpers, exact API methods and payloads, runtime recovery-receipt validation, confirmation/evidence payload builders, error mapping, session retention, and the shared mutation lock/request epoch. They do not render dialogs or replace this browser-level accessibility and navigation checklist.
