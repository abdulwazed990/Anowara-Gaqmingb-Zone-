# Security Specification — ANOWARA GAMING ZONE

## 1. Data Invariants
1. **Default Deny**: Every document path defaults to `false` unless explicitly permitted.
2. **Verified Admin & RBAC Isolation**:
   - Super Admin (`mohammadabdulwazed1@gmail.com` or the UID-bound owner in `/staff_bootstrap/claimed`) and active staff in `/staff/{email}` MUST be authenticated and EITHER have `request.auth.token.email_verified == true` OR match the `authUid == request.auth.uid` provisioned onto their `/staff/{email}` record.
   - `/staff_bootstrap/claimed` is write-once (atomic `existsAfter` with `/staff/{email}`) and permanently locks out self-bootstrap once claimed.
   - Unverified accounts, mismatched UIDs, or non-staff signed-in users cannot read PII (`bookings`, `customers`, `invoices`, `cash_movements`, `business_days`, `activity_logs`, `staff`).
3. **PII Isolation**:
   - Public visitors can read `settings/public`, `stations` (status & game only, zero customer phone/name), `games`, `products`, `media_gallery`, and `availability_slots` (date/station/time/status only, zero PII).
   - Public visitors can submit ONLY `PENDING` `ONLINE_PREBOOKING` documents in `bookings` and matching `PENDING` `availability_slots`, and cannot read or list `bookings`.
4. **Role Tier Enforcement**:
   - `SUPER_ADMIN`: Full read/write across all operational collections, staff management, settings, and deletions.
   - `MANAGER`: Manage stations, bookings, games, products, inventory, customers, invoices, cash movements, daily reports, media gallery. Cannot delete `SUPER_ADMIN` or edit `staff` roles.
   - `CASHIER`: Operate POS, stations, bookings, customers, invoices, stock sale updates, and cash register entries. Cannot modify games catalog, admin settings, staff roles, or delete historical records.
5. **Immutable Audit & Invoices**:
   - `activity_logs` are append-only (no update/delete).
   - `invoices` and `business_days` preserve historical records; only refunds/due updates by authorized staff are allowed on invoices.

## 2. Adversarial Payloads ("Dirty Dozen")
1. **Unverified Admin Email Spoof**: Signed-in user with `email: 'mohammadabdulwazed1@gmail.com'` and `email_verified: false` attempts to read `/customers` -> `PERMISSION_DENIED`.
2. **Privilege Self-Promotion**: Signed-in non-staff user creates `/staff/attacker@example.com` with `role: 'SUPER_ADMIN'` -> `PERMISSION_DENIED`.
3. **Public PII Scrape**: Unauthenticated user calls `list` on `/bookings` or `/customers` -> `PERMISSION_DENIED`.
4. **Fake Confirmed Pre-Booking**: Public visitor creates a booking with `status: 'CONFIRMED'` or `paymentStatus: 'PAID'` -> `PERMISSION_DENIED`.
5. **Shadow Field Injection on Booking**: Public visitor submits a pre-booking with extra `isAdminOverride: true` key -> `PERMISSION_DENIED` (`hasOnly` check).
6. **Oversized ID Poisoning**: Request targets `/games/` with a 200-char ID or invalid characters -> `PERMISSION_DENIED` (`isValidId`).
7. **Cashier Modifying Admin Settings**: Cashier attempts to update `/settings/admin` or `/staff/{email}` -> `PERMISSION_DENIED`.
8. **Cashier Deleting Invoice**: Cashier attempts `delete` on `/invoices/{id}` -> `PERMISSION_DENIED`.
9. **Public Price Tampering**: Public visitor attempts `update` on `/products/{id}` or `/settings/public` -> `PERMISSION_DENIED`.
10. **Audit Log Tampering**: Staff member attempts `update` or `delete` on `/activity_logs/{id}` -> `PERMISSION_DENIED`.
11. **Timestamp Forgery on Pre-Booking**: Public pre-booking sets `createdAt` to a past timestamp instead of `request.time` -> `PERMISSION_DENIED`.
12. **Array Bloat on Game Stations**: Staff attempts to write `assignedStationIds` with > 6 elements -> `PERMISSION_DENIED`.
13. **Member Self-Granting Free Hours**: Signed-in member creates or updates `/members/{uid}` setting `remainingMinutes > 0` without atomically redeeming an `ACTIVE` `/member_pins/{pinId}` -> `PERMISSION_DENIED`.
14. **Member PII List Scrape**: Signed-in non-staff member runs `list` on `/members` or `/member_pins` -> `PERMISSION_DENIED`.
15. **Double-Redeem PIN Replay**: Member tries to redeem an already `REDEEMED` PIN or hijack another player's assigned PIN -> `PERMISSION_DENIED`.
16. **Member Self-Accepting Play Request**: Member attempts to update `/member_requests/{id}` to `ACCEPTED` or inject `assignedStationId` -> `PERMISSION_DENIED`.

