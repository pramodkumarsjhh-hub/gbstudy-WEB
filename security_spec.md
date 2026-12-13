# Security Specification — GB STUDY Firestore Rules

## 1. Data Invariants
1. Public study platform catalogs (`/apps/{appId}`), GB STREAM OTT platforms (`/stream_apps/{streamId}`), global config (`/config/site`), carousel slides (`/sliders/{slideId}`), student notices (`/messages/{messageId}`), and the single-doc public catalog (`/public/catalog`) are readable without visitor login, while `list` queries explicitly enforce `resource.data` filters (`is_active == true`, `sort_order >= 0`, `is_published == true`, or `isAdmin()`).
2. All write operations (`create`, `update`, `delete`) across every collection strictly require `isSignedIn()`, `request.auth.token.email_verified == true`, and verified admin privilege (`isPrimaryAdmin()` or `/admins/{request.auth.uid}` existence).
3. Document IDs must satisfy `^[a-zA-Z0-9_-]{1,128}$` and match the document's `id` field.
4. Every string field enforces strict `.size()` bounds; `updatedBy` must equal `request.auth.uid`; `updatedAt` must equal `request.time`; and `created_at` is immutable across updates.
5. No user PII (`email`, `password`, secrets) is stored in public collections (`/apps`, `/stream_apps`, `/config`, `/sliders`, `/messages`, `/public`). Admin credentials live solely in Firebase Auth tokens and `/admins/{uid}` contains only non-PII `uid` + `grantedBy` + `createdAt`.
6. Permanent study platform entries (`/apps/{appId}`) cannot be deleted (`allow delete: if false`), and the pinned student letter (`gb-study-permanent-dear-students` / `is_permanent == true`) cannot be edited or deleted. Admin can add, edit, or delete OTT entries inside `/stream_apps/{streamId}`, and can attach bounded optional `image_data`, `poll_question`, and `poll_options` (up to 6 options) on `/messages/{messageId}` posts.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated App Create**: Anonymous client attempts `setDoc(doc(db, 'apps', 'x1'), validApp)` -> Denied (`request.auth == null`).
2. **Non-Admin Signed-In User App Create**: Authenticated non-admin Gmail attempts `create` on `/apps/x2` -> Denied (`isAdmin() == false`).
3. **Unverified Email Admin Spoof**: Token has admin email claim with `email_verified: false` -> Denied (`email_verified == true` check fails).
4. **Shadow Ghost Field Injection**: Admin attempts `create` on `/apps/x3` with extra `"ghostField": true` -> Denied (`keys().hasOnly(...)`).
5. **Privilege Escalation Self-Assign**: Non-admin user attempts `setDoc(doc(db, 'admins', myUid), { uid: myUid, ... })` -> Denied (`isPrimaryAdmin()` required).
6. **Oversized Logo / String Poisoning**: Admin attempts `create` on `/apps/x4` with `name` > 120 chars or `logo_url` > 600,000 chars -> Denied (`.size()` limits).
7. **Timestamp Forgery**: Admin sends `updatedAt: new Date(2020, 0, 1)` instead of `serverTimestamp()` -> Denied (`incoming().updatedAt == request.time`).
8. **Author UID Spoofing**: Admin sends `updatedBy: 'other-uid'` instead of `request.auth.uid` -> Denied (`incoming().updatedBy == request.auth.uid`).
9. **Immutable `created_at` Mutation**: Admin tries to change `created_at` during `/apps/{id}` update -> Denied (`incoming().created_at == existing().created_at`).
10. **Permanent App Deletion**: Even Primary Admin attempts `deleteDoc(doc(db, 'apps', 'dc17d565...'))` -> Denied (`allow delete: if false`).
11. **Permanent Student Letter Tampering**: Admin tries to update or delete `/messages/gb-study-permanent-dear-students` -> Denied.
12. **Blanket Disabled App Scraping**: Non-admin queries `collection(db, 'apps')` without `where('is_active', '==', true)` -> Denied (`allow list` evaluates `resource.data.is_active == true`).
