# Temporary production dependency audit exceptions

The exceptions below are authorized under
[`SECURITY_AUDIT_POLICY.md`](./SECURITY_AUDIT_POLICY.md). The production audit
wrapper accepts only the exact advisory URLs listed in
`scripts/audit-production.mjs`; it fails on any additional finding and after an
exception's expiration date. Merging the release pull request constitutes the
required approval.

## GHSA-mrhx-c7xc-m3w5 — Zod uncontrolled resource consumption

- **Affected dependency:** `zod@3.25.76`, through the production ATProto API and
  browser OAuth clients
- **Severity and impact:** high-severity availability risk. A sufficiently large,
  invalid array reaching an affected Zod array validator may exhaust memory and
  crash the browser tab. The advisory reports no confidentiality or integrity
  impact.
- **Exposure:** an attacker must cause Hypo to validate an oversized response
  from an ATProto service, such as a PDS or OAuth endpoint. Hypo does not run a
  server process, so the affected resource is the user's isolated browser tab.
- **Mitigations:** The browser OAuth client receives a checked fetch implementation.
  Before handing JSON responses to the client, it rejects arrays longer than
  4,096 elements, more than 65,536 fields and elements in aggregate, and bodies
  over 16 MiB. Blob downloads bypass JSON validation. The limits reduce the
  exposure to oversized server responses. They do not patch Zod or cover
  values read from local storage. The audit permits only the reviewed Zod
  version and advisory. All other findings and incomplete audits fail closed.
- **Why it is not patched here:** as of December 23, 2026, even the latest
  `@atproto/api` (0.34.3) and `@atproto/oauth-types` (0.9.1)
  declare Zod 3. Forcing Zod 4.6.6 or later would move those authentication and
  protocol libraries outside their supported dependency range. No patched Zod 3
  release is available.
- **Resolution:** update the ATProto API and OAuth client as soon as their
  supported dependency graph includes a patched Zod release, then remove the
  exception and audit wrapper entry.
- **Owner:** Hypo maintainers
- **Expires:** 2027-01-22

References: [GitHub advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5),
[ATProto validator-tracking issue](https://github.com/bluesky-social/atproto/issues/4503).
