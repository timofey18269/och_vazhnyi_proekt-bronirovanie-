-- Очищает все таблицы сервиса бронирования.
-- Перед запуском проверьте, к какой базе PostgreSQL подключены.
-- После COMMIT удалённые данные можно восстановить из резервной копии.

BEGIN;

TRUNCATE TABLE
    public.notifications,
    public.audit_log,
    public.bookings,
    public.auth_sessions,
    public.login_attempts,
    public.guests,
    public.staff_users,
    public.tables,
    public.rooms,
    public.booking_rules,
    public.restaurant_schedule_exceptions,
    public.restaurant_weekly_hours,
    public.restaurants
RESTART IDENTITY RESTRICT;

COMMIT;
