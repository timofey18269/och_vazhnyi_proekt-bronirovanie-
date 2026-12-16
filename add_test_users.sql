-- Для локальной тестовой базы с уже созданной схемой.
-- Гость: guest@example.com / guest123 (телефон: +79990000001)
-- Администратор: admin@example.com / admin123
-- Хостесы: hostess@example.com, hostess2@example.com, hostess3@example.com / hostess123
-- Пароли записываются как хеши ASP.NET Core Identity.

BEGIN;

INSERT INTO staff_users (full_name, email, password_hash, role)
VALUES ('Тестовый администратор', 'admin@example.com',
        'AQAAAAIAAYagAAAAEJGEdEcwAxplKEo3vtgUlRGy+dxKjgTJyZLXAVs/34AaJKNf7e/jjdLAyHoEY1AB4Q==', 'administrator')
ON CONFLICT (lower(email)) DO NOTHING;

CREATE TEMP TABLE demo_restaurants ON COMMIT DROP AS
SELECT * FROM (VALUES
    ('ad978c5d-b6e7-46fb-842e-008aabe99637'::uuid, 'Городское кафе',
     'Кафе с завтраками и обедами.', 'Самара, ул. Галактионовская, 100', '+79990000002',
     time '09:00', time '21:00', time '10:00', time '22:00',
     15, 45, 120, 10, 30, 30, 15, true, 2, 'hostess@example.com'),
    ('e5e24cea-13f1-48cb-8573-2b0299b8cb39'::uuid, 'Семейный ресторан',
     'Ресторан для семейных обедов и ужинов.', 'Самара, ул. Самарская, 85', '+79990000003',
     time '11:00', time '22:30', time '10:30', time '23:00',
     20, 60, 160, 15, 45, 45, 20, false, 3, 'hostess2@example.com'),
    ('d51d7a1f-fd47-467d-84bf-72d81c648e5d'::uuid, 'Вечернее бистро',
     'Бистро с поздними ужинами.', 'Самара, ул. Ленинградская, 40', '+79990000004',
     time '16:00', time '23:30', time '14:00', time '00:30',
     30, 90, 180, 20, 21, 60, 10, true, 1, 'hostess3@example.com')
) AS fixture (request_id, name, description, address, phone,
              weekday_opens, weekday_closes, weekend_opens, weekend_closes,
              slot_minutes, min_duration_minutes, max_duration_minutes, buffer_minutes,
              horizon_days, lead_time_minutes, late_wait_minutes, auto_confirm, reminder_hours,
              hostess_email);

INSERT INTO restaurants (name, description, address, phone, time_zone, creation_request_id, owner_admin_id)
SELECT fixture.name, fixture.description, fixture.address, fixture.phone, 'Europe/Samara',
       fixture.request_id, owner.id
FROM demo_restaurants AS fixture
CROSS JOIN staff_users AS owner
WHERE lower(owner.email) = 'admin@example.com' AND owner.role = 'administrator'
ON CONFLICT (creation_request_id) DO NOTHING;

-- Ограничиваем дальнейшие вставки тестовыми ресторанами этого владельца.
CREATE TEMP VIEW demo_owned_restaurants AS
SELECT restaurant.id AS restaurant_id, fixture.*
FROM demo_restaurants AS fixture
JOIN restaurants AS restaurant ON restaurant.creation_request_id = fixture.request_id
JOIN staff_users AS owner ON owner.id = restaurant.owner_admin_id
WHERE lower(owner.email) = 'admin@example.com';

-- Дополняем описание ресторана, созданного предыдущей версией скрипта.
UPDATE restaurants AS restaurant
SET description = fixture.description
FROM demo_owned_restaurants AS fixture
WHERE restaurant.id = fixture.restaurant_id AND restaurant.description IS NULL;

INSERT INTO restaurant_weekly_hours (restaurant_id, day_of_week, opens_at, closes_at, is_closed)
SELECT fixture.restaurant_id, day.number,
       CASE WHEN day.number <= 5 THEN fixture.weekday_opens ELSE fixture.weekend_opens END,
       CASE WHEN day.number <= 5 THEN fixture.weekday_closes ELSE fixture.weekend_closes END,
       false
FROM demo_owned_restaurants AS fixture
CROSS JOIN generate_series(1, 7) AS day(number)
ON CONFLICT (restaurant_id, day_of_week) DO NOTHING;

INSERT INTO booking_rules (restaurant_id, slot_minutes, min_duration_minutes, max_duration_minutes,
                           buffer_minutes, horizon_days, lead_time_minutes, late_wait_minutes,
                           auto_confirm, reminder_hours)
SELECT restaurant_id, slot_minutes, min_duration_minutes, max_duration_minutes, buffer_minutes,
       horizon_days, lead_time_minutes, late_wait_minutes, auto_confirm, reminder_hours
FROM demo_owned_restaurants
ON CONFLICT (restaurant_id) DO NOTHING;

INSERT INTO guests (name, phone, email, password_hash, consent_at)
SELECT 'Тестовый гость', '+79990000001', 'guest@example.com',
       'AQAAAAIAAYagAAAAEEJ3XQZSqrMxav6b93mail4T4gKhBPzrFt+4Q8naYMdSRNjikC8EZduw0GMmsXlo+g==',
       now()
WHERE NOT EXISTS (SELECT 1 FROM guests WHERE lower(btrim(email)) = 'guest@example.com')
ON CONFLICT (phone) DO NOTHING;

INSERT INTO staff_users (restaurant_id, full_name, email, password_hash, role)
SELECT restaurant_id, 'Хостес — ' || name, hostess_email,
       'AQAAAAIAAYagAAAAED49CygVEQnj4Q8McQJpSsFN5SyNDYNPCHvrAn5iJsPCb3WxQnlUx92a5rFntC4C0g==',
       'hostess'
FROM demo_owned_restaurants
ON CONFLICT (lower(email)) DO NOTHING;

DROP VIEW demo_owned_restaurants;
COMMIT;
