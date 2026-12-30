# Direct-Xfer 1.72.8 — Container Node 22.24.0 security update & Perl VEX verification

## Summary

Version 1.72.8 updates the pinned Node.js container base images to `22.24.0` to remediate all 35 fixable Node.js vulnerabilities reported by Docker Scout (`12 High`, `19 Medium`, `4 Low`), and adds build-time verification and OpenVEX statements for three verified `perl-base` false positives (`2 Critical`, `1 High`).

### Container security changes
- **Node.js base image upgrade (35 CVEs fixed):**
  - `Dockerfile`: `node:22.23.2-trixie-slim` → `node:22.24.0-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298`
  - `oauth-broker/Dockerfile`: `node:22.23.2-alpine` → `node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400`
  - Resolves all 12 High, 19 Medium, and 4 Low Node.js vulnerabilities fixed across Node 22.23.4, 22.23.5, and 22.24.0.
- **Verified `perl-base` false positives (`vulnerable_code_not_present`):**
  - `CVE-2026-151128` (Critical) and `CVE-2026-151129` (Critical) affect Perl's `Module::Load` (`Module/Load.pm`), and `CVE-2026-148636` (High) affects `CPAN::Meta::YAML` (`CPAN/Meta/YAML.pm`). Both modules are shipped in Debian's `perl-modules-5.40`, not `perl-base`.
  - Added fail-closed build-time assertions in `Dockerfile` proving `perl-modules-5.40`, `Module/Load.pm`, and `CPAN/Meta/YAML.pm` are absent from the final image, and documented all three in `security/openvex.json`.
- **Docker Hub CI publishing:** Includes `.github/workflows/docker-publish.yml` with immutable SHA-pinned Docker actions, `provenance: mode=max`, and `sbom: true`.

## Verification

- `npm test` — 1,285 tests (1,284 passed, 0 failed, 1 skipped)
- `node scripts/sync-windows-runtime-manifest.js --check` — 104 entries, 0 hash updates
- PWA release metadata synchronized to `1.72.8` / `2026.12.30-pwa523` / `v=503`.
