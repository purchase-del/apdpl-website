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

## Salesman profile access

1. Run the trusted Python synchronization separately when approved. It writes performance records to `daily_performance/{Salesman_Key}` and salesman profiles to `salesmen/{Salesman_Key}`.
2. The profile payload retains `Email_ID` and adds `Normalized_Email` for the verified-email lookup. The sync creates new profiles with `Role: Salesman` and `Account_Status: Unmapped`.
3. In the Console, verify the profile and set `Account_Status` to `Active` only for a confirmed account mapping. Keep `Role` as `Salesman` and `Normalized_Email` as the trimmed lowercase email.
4. A verified email matching zero or multiple active profiles is denied access. The dashboard does not select a profile from a URL or user-controlled key.

Blank source emails cannot be mapped to a Google account and remain inaccessible to the Salesman Dashboard until the source mapping is resolved.
