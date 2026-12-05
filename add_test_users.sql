-- Для локальной тестовой базы с уже созданной схемой.
-- Гость: guest@example.com / guest123 (телефон: +79990000001)
-- Администратор: admin@example.com / admin123
-- Хостес: hostess@example.com / hostess123
-- Пароли записываются как хеши ASP.NET Core Identity.

BEGIN;

INSERT INTO restaurants (name, address, phone, time_zone, creation_request_id)
VALUES ('Тестовый ресторан', 'Учебный адрес', '+79990000002', 'Europe/Samara',
        'ad978c5d-b6e7-46fb-842e-008aabe99637')
ON CONFLICT (creation_request_id) DO NOTHING;

INSERT INTO guests (name, phone, email, password_hash, consent_at)
SELECT 'Тестовый гость', '+79990000001', 'guest@example.com',
       'AQAAAAIAAYagAAAAEEJ3XQZSqrMxav6b93mail4T4gKhBPzrFt+4Q8naYMdSRNjikC8EZduw0GMmsXlo+g==',
       now()
WHERE NOT EXISTS (SELECT 1 FROM guests WHERE lower(btrim(email)) = 'guest@example.com')
ON CONFLICT (phone) DO NOTHING;

INSERT INTO staff_users (restaurant_id, full_name, email, password_hash, role)
SELECT restaurant.id, fixture.full_name, fixture.email, fixture.password_hash, fixture.role::staff_role
FROM restaurants AS restaurant
CROSS JOIN (VALUES
    ('Тестовый администратор', 'admin@example.com',
     'AQAAAAIAAYagAAAAEJGEdEcwAxplKEo3vtgUlRGy+dxKjgTJyZLXAVs/34AaJKNf7e/jjdLAyHoEY1AB4Q==', 'administrator'),
    ('Тестовая хостес', 'hostess@example.com',
     'AQAAAAIAAYagAAAAED49CygVEQnj4Q8McQJpSsFN5SyNDYNPCHvrAn5iJsPCb3WxQnlUx92a5rFntC4C0g==', 'hostess')
) AS fixture (full_name, email, password_hash, role)
WHERE restaurant.creation_request_id = 'ad978c5d-b6e7-46fb-842e-008aabe99637'
ON CONFLICT (lower(email)) DO NOTHING;

COMMIT;
