# Final requirements and design package

Version 1.1 · 12 December 2026

This directory is the maintained, implementation-aligned documentation set for
QAU HMS. The original project material remains in its historical locations and
on the `srs` and `design` branches; it has not been rewritten. Those sources
include heading-only SRS Markdown, proposed service specifications, and legacy
diagrams whose schemas and payment-gateway flow do not match the delivered
system. See [source limitations](SRS.md#source-status-and-traceability-ids).

## Documents

- [Final SRS](SRS.md) — versioned requirements, approved policies, and deferred scope.
- [Traceability matrix](TRACEABILITY.md) — implementation and evidence mapping.
- [Editable diagrams](DIAGRAMS.md) — Mermaid architecture, data, class, use-case,
  and workflow diagrams.
- [Architecture and modules](ARCHITECTURE.md) — implemented layers, module
  boundaries, and recurring integrity patterns.
- [Security and roles](SECURITY_AND_ROLES.md) — authorization, session policy,
  data boundaries, and security limitations.
- [UAT and verification evidence](UAT_AND_EVIDENCE.md) — historical and final
  I.4.4 automated results, owner-reported acceptance, and outstanding
  verification.

Operational references: [deployment](../../DEPLOYMENT.md),
[integration testing](../../backend/INTEGRATION_TESTING.md),
[identity and session foundation](../../backend/IDENTITY_FOUNDATION.md),
[housing migration](../../backend/HOUSING_MIGRATION.md),
[financial rules](../../backend/FEE_MANAGEMENT.md),
[reporting](../../backend/REPORTING.md), and
[backup and recovery](../../BACKUP_RESTORE.md).

The matrix records the best evidence available at this checkpoint. It is not a
claim of formal external certification, complete institutional sign-off, or
production readiness.
