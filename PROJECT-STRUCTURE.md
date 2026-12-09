# APDPL Website Project Structure

## Deployment model

- `docs/` is the GitHub Pages publish root on `main`; it contains the public homepage and deployed static assets.
- `site/` is the development mirror of the homepage and its assets.
- `Salesman_Dahsboard/` contains Firebase dashboard source, local sync services, tests, and setup documentation.
- `Reports/` contains local operational reports. Existing tracked files remain tracked until separately reviewed; `.gitignore` does not untrack them.

## Main paths

```text
apdpl-website/
├── .gitignore
├── README.md
├── PROJECT-STRUCTURE.md
├── SECURITY.md
├── docs/
│   ├── CNAME
│   ├── index.html
│   └── assets/                 # Published dashboard and website assets
├── site/
│   ├── index.html
│   └── assets/                 # Development mirror assets
├── Salesman_Dahsboard/
│   ├── firestore.rules
│   ├── firebase.json
│   ├── functions/              # Trusted admin provisioning function
│   ├── js/                     # Dashboard source modules
│   ├── tests/                  # Local unit tests
│   ├── data/
│   │   ├── sample-performance.json   # Synthetic fixture
│   │   └── private/                  # Ignored local operational snapshot
│   ├── local_sync_service.py
│   ├── scheduled_sync.py
│   └── sync_excel_to_firebase.py
└── Reports/                    # Local business reports; keep out of public artifacts
```

## Source and deployment copies

Dashboard JavaScript under `Salesman_Dahsboard/js/` is copied into both `site/assets/` and `docs/assets/`. The deployed HTML adjusts relative paths for its location under `docs/assets/`. Keep these copies synchronized and compare local references before deployment. GitHub Pages does not publish the repository root or `Salesman_Dahsboard/` directly.

The former browser-only administrator password prototype is disabled. Its JavaScript asset remains as a harmless stub for compatibility; the homepage no longer loads it. The genuine Salesman Dashboard login remains Firebase Google sign-in with Firestore authorization rules.

## Operational data and configuration

The tracked `Salesman_Dahsboard/data/sample-performance.json` contains synthetic example values only. The local sync service reads and updates `Salesman_Dahsboard/data/private/sample-performance.json`, which is ignored by Git. The local configuration copy `Salesman_Dahsboard/config/admin_config.local.json` is also ignored. Keep service-account credentials, workbooks, reports, logs, and business exports outside tracked/public artifacts.

Ignore rules do not remove files already in Git history or index. Review existing tracked reports and local logs separately; no history rewrite or production deployment is part of this implementation.

## Firebase and synchronization

- `firestore.rules` is reviewed source only; it is not automatically published by the current `firebase.json`.
- `functions/` contains the admin provisioning endpoint and its unit tests. Cloud Function deployment requires a separate approval.
- `sync_excel_to_firebase.py` contains the Excel schema validation and Firestore uploader.
- `local_sync_service.py` serves dashboard assets and the private local JSON over IPv4 loopback and performs the local workbook export.
- `scheduled_sync.py` performs a verified pre-upload backup before starting the uploader.
- `sync_status_publisher.py` publishes a sanitized status payload; its Git commit/push behavior is operational and must not be invoked as part of local validation.

## Validation

Use isolated test fixtures and Firebase emulators where available. Never point tests or restore drills at production. Before any separately approved publish, verify dashboard source/deployed copies, local asset paths, Firebase rules, and that no private data is staged or included in `docs/`.