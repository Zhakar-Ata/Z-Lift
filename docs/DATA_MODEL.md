# مدل دادهٔ فعلی (Current data model)

> این سند **وضعیت امروز** مدل داده را توصیف می‌کند. اسناد `PHASE2B*` تاریخ فازها
> هستند و جای این سند را نمی‌گیرند.

## ۱) ذخیره‌سازی

| لایه | نام | نقش |
|---|---|---|
| IndexedDB | `zlift-data` (نسخهٔ ۳) | دیتابیس اصلی ساختاریافته |
| IndexedDB | `zlift-photos` (نسخهٔ ۱) | فقط payload عکس‌ها (`{id, data}`) |
| localStorage | `zlift_db` / `zlift_db_mirror` | منبع مهاجرت و fallback اجباری وقتی IndexedDB در دسترس نیست |
| localStorage | `zlift_token`, `zlift_theme`, `zlift_lang`, `zlift_backup_snooze`, `zlift_last_external_backup`, `zlift_migration_status` | فقط session/تنظیمات رابط |

- مسیر نوشتن: `api()` → `_apiLocal()` (در `js/database/api-local.js`) → `_lsSave()` →
  `STRUCTURED_DB.save()` → `writeAggregate()` که **کل aggregate را در یک تراکنش بازنویسی
  می‌کند** (هزینه O(کل رکوردها) در هر save؛ در `qa/perf.js` اندازه‌گیری شده است).
- اگر IndexedDB نباشد یا مهاجرت تأیید نشود، `mode === 'localStorage-fallback'` و
  همه‌چیز در `zlift_db` می‌نشیند (ظرفیت واقعی ~۵ مگابایت).
- عکس‌ها: متادیتا در aggregate، payload در `zlift-photos`. پرچم `inIdb` می‌گوید
  payload کجاست. `_migratePhotosToIdb()` یک‌طرفه و تأییدشده است (بدون تأیید، چیزی حذف نمی‌شود).

## ۲) موجودیت‌ها

```
project (ساختمان) 1 ── n elevator (شفت)
project 1 ── n { service, invoice, contract, checklist, measurement,
                 reminder, photo, diagSession, calcSave, issue, safetyLog,
                 note, tool }
part (انبار) 1 ── n history[]   (تاریخچهٔ مصرف/برگشت، تغییرناپذیر)
user 1 ── n session
```

- **شفت اول (legacy mirror):** `elevator.id === project.id` همیشه. فیلدهای فنی پروژه
  (`ELEVATOR_SPEC_FIELDS`) در همین رکورد آینه می‌شوند تا QR، عمق‌لینک و API قدیمی کار کند.
- **شفت‌های بعدی:** شناسهٔ مستقل، `projectId` واقعی، پروفایل کامل؛ `project.elevatorProfiles[id]`
  فقط برای بازسازی هنگام restore نگه داشته می‌شود.
- **مالکیت رکورد:** `ELEVATOR_OWNED_COLLECTIONS = services, measurements, diagSessions,
  checklists, issues, safetyLogs` هر رکورد را با جفت `projectId + elevatorId` می‌شناسند.
  بقیهٔ کالکشن‌ها فقط `projectId` دارند و `elevatorId` روی آن‌ها حذف می‌شود.
- **فضای کاری هر کاربر:** هر رکورد تجاری `_owner` دارد؛ خواندن فقط رکوردهای همان کاربر را
  برمی‌گرداند. `db._ownerSince` مرز رکوردهای بدون `_owner` (حساب‌های قدیمی) است.

## ۳) حذف و جدا‌سازی (سیاست detach-and-stamp)

هیچ‌چیز در مسیر حذف، تاریخچه را نابود نمی‌کند:

- حذف پروژه: رکوردهای وابسته حذف نمی‌شوند؛ `projectId` خالی و `projectInfo`
  با `projectId:<old-id>` مهر می‌شود (و `elevatorId`/`elevatorInfo` هم همین‌طور).
- حذف شفت: فقط وقتی هیچ رکورد وابسته‌ای ندارد و آخرین شفت نیست.
- حذف سرویس: قطعات مصرف‌شده به انبار برمی‌گردند (سقف = چیزی که واقعاً کم شده بود).
- `writeAggregate()` نباید هیچ رکوردی را «فیلتر» کند؛ هر ناسازگاری باید در
  `verifyAggregate()` بلند شود، نه بی‌صدا پاک شود.

## ۴) بکاپ (فرمت `v8`)

- یک JSON خودکفا: کالکشن‌ها + `settings` + متادیتا + `integrity.checksum`.
- بکاپ **هیچ رکورد `elevators` ندارد**؛ هنگام restore از جفت‌های صریح
  `projectId+elevatorId` و سپس `project.elevatorProfiles` بازسازی می‌شود.
- checksum از `fnv1a32` روی JSON پایدار (کلیدهای مرتب، بلوک‌های `integrity` حذف‌شده)
  محاسبه می‌شود. پیاده‌سازی فعلی **streaming** است؛ خروجی باید بایت‌به‌بایت با نسخهٔ
  قدیمی یکی باشد و `qa/hardening.js` این قرارداد را قفل کرده است.
- اعتبارسنجی (`auditBackupData`) علاوه بر ساختار: شناسه‌های امن (`BACKUP_ID_RE`)،
  نبود کلید `__proto__`، و data-URL معتبر برای عکس‌ها.

## ۵) نسخه‌ها

| ثابت | محل | معنی |
|---|---|---|
| `APP_VERSION` | `js/core/app-core.js` | نسخهٔ اپ (باید با `package.json` یکی باشد — تست شده) |
| `DB_SCHEMA_VERSION` | `js/core/app-core.js` | نسخهٔ طرح داده (۳) |
| `BACKUP_FORMAT_VERSION` | `js/core/app-core.js` | فرمت بکاپ (۸) |
| `MIGRATION_VERSION` | `js/database/structured-db.js` | نسخهٔ مهاجرت localStorage → IndexedDB |
| `CACHE_VERSION` / `CACHE` | `js/core/app-core.js` / `sw.js` | نام کش سرویس‌ورکر (باید یکی باشند — تست شده) |
