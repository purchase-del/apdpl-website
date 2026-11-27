# Firebase Admin and Salesman Provisioning

These are manual Firebase Console steps. The dashboards never create or change authorization records.

## First Admin

1. In Firebase Authentication, enable Google and sign in once with the intended administrator account.
2. Copy that user's Firebase Authentication UID and verified email from the Authentication user list.
3. In Cloud Firestore `(default)`, create a document in `admins` whose document ID is that exact UID.
4. Add these fields:

   | Field | Type | Value |
   | --- | --- | --- |
   | `Role` | string | `Admin` |
   | `Status` | string | `Active` |
   | `Email_ID` | string | The verified email, normalized to lowercase and trimmed |

5. Review and test `firestore.rules` before manually publishing the rules in the Firebase Console. This project does not deploy rules automatically.

Do not create an admin based only on an email address. Do not place service-account credentials in this project or browser code.

## Salesman role mapping

1. After the user's Google account is verified in Firebase Authentication, copy its Firebase UID.
2. In Cloud Firestore `(default)`, create `salesman_auth/{Firebase_UID}` with these fields:

   | Field | Type | Value |
   | --- | --- | --- |
   | `Role` | string | `Salesman` |
   | `Account_Status` | string | `Active` only after identity approval; otherwise `Unmapped` or `Inactive` |
   | `Salesman_Key` | string | The exact existing key used by `salesmen/{Salesman_Key}` and `daily_performance/{Salesman_Key}` |

3. Verify that the UID has no `admins/{Firebase_UID}` document. An account with both role documents is denied as ambiguous.
4. Keep each `Salesman_Key` assigned to only one authorized Firebase UID. This uniqueness must be checked during trusted provisioning.

The Python sync continues to write the source profile to `salesmen/{Salesman_Key}` and performance data to `daily_performance/{Salesman_Key}`. It does not create or modify `salesman_auth` authorization mappings. The dashboard role lookup uses the Firebase UID document path and does not use email matching, a URL, or browser-side role selection.
