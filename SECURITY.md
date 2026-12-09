# Security and operational data

## Browser and Firebase boundaries

- Firebase web configuration is public client configuration. Restrict its API key in Firebase/Google Cloud to the intended APIs and authorized domains; it is not an authorization control.
- Dashboard identity uses Firebase Google sign-in. The Firestore rules in `Salesman_Dahsboard/firestore.rules` are the backend access boundary: browser writes are denied, admins can read dashboard data, and a salesman is restricted to the document key in that user's UID-owned role mapping.
- The checked-in rules are source only. `firebase.json` does not configure Firestore rules deployment. Verify the actual deployed rules in the Firebase Console before relying on them. Do not publish rules from a local change without a separate deployment authorization.
- Keep each active `Salesman_Key` mapped to at most one UID. Current setup is manual; verify uniqueness in trusted provisioning and resolve duplicate mappings before granting access.
- Admin provisioning accepts verified Google identity tokens and uses a source-controlled allowlist. The allowlist is not a credential, but it contains personal identifiers. Review its exposure and deployment behavior before changing how it is configured.
- The former homepage browser-password prototype is disabled. Never reintroduce browser-side passwords, password hashes, or UI-only role checks as a security boundary.

## Local business data

- `Salesman_Dahsboard/data/sample-performance.json` is synthetic test/demo data. It is not the source for business sync.
- The local sync service reads and atomically updates `Salesman_Dahsboard/data/private/sample-performance.json`. This path is ignored by Git and served only through the loopback-only local service.
- `Salesman_Dahsboard/config/admin_config.local.json` preserves a local legacy configuration copy and is ignored. It is not consumed by the current Cloud Function code.
- Keep service-account files, workbooks, exports, logs, and reports outside public artifacts. Do not copy live datasets into `docs/` or `site/`.
- The ignore rules do not untrack files already committed. Existing reports/logs and historical data need a repository-owner review. This project has not rewritten Git history.

## Sync and recovery

- The scheduled runner validates its external configuration and service-account identity, creates an external Firestore backup, reads it back, and verifies document counts and a content hash before starting the uploader.
- Backups contain business data. Store them outside the repository with restricted access and an explicit retention policy. A successful local hash check does not prove that a restore works; perform restore drills only in an isolated Firebase project.
- The local sync server binds to `127.0.0.1`, checks host/origin on sync requests, accepts empty-body POSTs only, and serializes concurrent syncs with a lock. Do not expose it through a tunnel or reverse proxy.
- Scheduled sync logs omit child-process output and exception details to reduce data exposure. The uploader source contains older logging behavior and is currently an existing staged file; review it separately before changing that file.

## Safe local checks

Use unit tests with synthetic fixtures. Rules tests should use the Firebase Emulator Suite and must cover verified/unverified users, inactive and ambiguous role records, admin reads, salesman own-key reads, cross-key denial, writes, and duplicate mapping prevention. Never point tests at production Firebase or submit a real contact form.

Before deployment, independently verify current Firebase rules, Auth authorized domains, API-key restrictions, function settings, GitHub repository visibility/history, and the live website. A local source review cannot establish those production settings.
