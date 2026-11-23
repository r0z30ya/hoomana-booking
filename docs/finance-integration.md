# اتصال مالی هومانا

مبنای بررسی: `bdfece2ee7f19fc4384ce437884604e9239c6c8c`، workspace ریشه (نه برنامه‌های جداگانه داخل hnobat).

|حالت|مجموعه و بیمار|پزشک، خدمت، قیمت|رزرو|
|---|---|---|---|
|SOLO|`currentSession.activeTenantId` و `Tenant.practiceType`؛ `ClientRecord` منتخب یا تطبیق غیرمبهم نام و موبایل در `apps/api/src/scheduling/routes.ts`|`SchedulingDoctor` همان مجموعه با host موتور؛ ایجاد پزشک دوم در SOLO ممنوع است. سرویس مستقیم موتور فقط عنوان و مشخصات زمان‌بندی دارد، نه قیمت. در صورت وجود `DoctorServiceAssignment`، تعرفه از `ClinicService` همان مجموعه است.|پنل اصلی `apps/web/src/panel/{PanelShell,AppointmentsPage}.tsx` پزشک و خدمت را بارگیری کرده و به `/tenant/scheduling/doctors/:doctorId/bookings` می‌فرستد. uid پاسخ موتور با بیمار و پزشک در `ClientBookingLink` ثبت می‌شود.|
|CLINIC|همان جلسه و پرونده؛ هر انتساب محدود به tenant است.|پزشک انتخابی با host سمت سرور بررسی می‌شود. assignment شناسه event type موتور را به کاتالوگ و `totalTomans/depositTomans` وصل می‌کند. سرویس بدون assignment هم در مسیر فعلی مجاز است.|همان endpoint؛ لغو پس از بررسی مالکیت host در همان فایل. وضعیت CONFIRMED به معنی انجام نیست.|

`packages/db/src/tenant.ts` زمینه تراکنشی RLS را تنظیم می‌کند. `packages/db/prisma/migrations/20261118160000_client_records/migration.sql` به نقش برنامه برای دریافت فقط SELECT و INSERT می‌دهد ولی ارجاع بیمار CASCADE است. دریافت قبلی در همان `client_payments` باقی می‌ماند، بدون حدس نوبت. سیاست دسترسی صندوق مطابق `apps/api/src/clients/routes.ts` و منوی accounting است. منطقه زمانی زمان‌بندی پنل `Asia/Tehran` است.
