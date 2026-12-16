using System.Globalization;
using System.Text.Json;
using Npgsql;
using NpgsqlTypes;

namespace Booking.Api.Database;

internal sealed partial class RestaurantWriter
{
    private const string EditableRestaurant = """
        FROM staff_users admin JOIN restaurants r ON
            (admin.role = 'administrator' AND r.owner_admin_id = admin.id AND r.id = @restaurant)
            OR (admin.role = 'manager' AND r.id = admin.restaurant_id AND (@restaurant IS NULL OR r.id = @restaurant))
        """;

    public async Task<JsonElement?> ReadForEditAsync(int staffId, int? restaurantId, CancellationToken token)
    {
        await using var connection = await dataSource.OpenConnectionAsync(token);
        return await ReadForEditAsync(new BookingStore(connection), staffId, restaurantId, token);
    }

    private static async Task<JsonElement?> ReadForEditAsync(BookingStore store, int staffId, int? restaurantId, CancellationToken token)
    {
        await using var command = store.Command("""
            SELECT json_build_object(
                'id', r.id, 'version', r.xmin::text, 'name', r.name, 'description', coalesce(r.description, ''),
                'address', r.address, 'phone', r.phone, 'timeZone', r.time_zone, 'bookingRulesVersion', 3,
                'weekly', (SELECT json_agg(json_build_object(
                    'opensAt', coalesce(to_char(h.opens_at, 'HH24:MI'), ''),
                    'closesAt', coalesce(to_char(h.closes_at, 'HH24:MI'), ''),
                    'closed', coalesce(h.is_closed, true)) ORDER BY day)
                    FROM generate_series(1, 7) AS day LEFT JOIN restaurant_weekly_hours h
                    ON h.restaurant_id = r.id AND h.day_of_week = day),
                'exceptions', coalesce((SELECT json_agg(json_build_object(
                    'date', e.schedule_date, 'opensAt', coalesce(to_char(e.opens_at, 'HH24:MI'), ''),
                    'closesAt', coalesce(to_char(e.closes_at, 'HH24:MI'), ''), 'closed', e.is_closed, 'reason', e.reason)
                    ORDER BY e.schedule_date) FROM restaurant_schedule_exceptions e WHERE e.restaurant_id = r.id), '[]'::json),
                'bookingRules', json_build_object('slotMinutes', b.slot_minutes,
                    'minDurationMinutes', b.min_duration_minutes, 'maxDurationMinutes', b.max_duration_minutes,
                    'bufferMinutes', b.buffer_minutes, 'leadTimeMinutes', b.lead_time_minutes,
                    'lateWaitMinutes', b.late_wait_minutes, 'autoConfirm', coalesce(b.auto_confirm, false)),
                'rooms', coalesce((SELECT json_agg(json_build_object(
                    'id', room.id::text, 'dbId', room.id, 'name', room.name, 'plan', room.floor_plan)
                    ORDER BY room.id) FROM rooms room WHERE room.restaurant_id = r.id), '[]'::json),
                'hostesses', coalesce((SELECT json_agg(json_build_object(
                    'id', s.id, 'fullName', s.full_name, 'email', s.email) ORDER BY s.id)
                    FROM staff_users s WHERE s.restaurant_id = r.id AND s.role = 'hostess' AND NOT s.is_blocked), '[]'::json)
            )::text
            """ + "\n" + EditableRestaurant + "\n" + """
            LEFT JOIN booking_rules b ON b.restaurant_id = r.id
            WHERE admin.id = @staff AND NOT admin.is_blocked
            """);
        command.Parameters.AddWithValue("staff", staffId);
        command.Parameters.AddWithValue("restaurant", NpgsqlDbType.Integer, (object?)restaurantId ?? DBNull.Value);
        return await command.ExecuteScalarAsync(token) is string json
            ? JsonSerializer.Deserialize<JsonElement>(json) : null;
    }

    public async Task<JsonElement> UpdateAsync(int staffId, int? requestedRestaurantId, string version, RestaurantDraft draft, CancellationToken token)
    {
        var core = PrepareCore(draft);
        var rules = PrepareRules(draft.BookingRules);
        var rooms = (draft.Rooms ?? throw new RestaurantDraftException("Отсутствует список залов."))
            .Select(room => PrepareRoom(room, editing: true)).ToArray();
        var hostesses = PrepareHostesses(draft.Hostesses ?? throw new RestaurantDraftException("Отсутствует список хостесов."),
            editing: true);

        await using var connection = await dataSource.OpenConnectionAsync(token);
        await using var transaction = await connection.BeginTransactionAsync(token);
        var store = new BookingStore(connection, transaction);
        int restaurantId;
        await using (var command = store.Command("""
            SELECT r.id, r.xmin::text
            """ + "\n" + EditableRestaurant + "\n" + """
            WHERE admin.id = @staff AND NOT admin.is_blocked
            FOR UPDATE OF r FOR SHARE OF admin
            """))
        {
            command.Parameters.AddWithValue("staff", staffId);
            command.Parameters.AddWithValue("restaurant", NpgsqlDbType.Integer, (object?)requestedRestaurantId ?? DBNull.Value);
            await using var reader = await command.ExecuteReaderAsync(token);
            if (!await reader.ReadAsync(token))
                throw new BookingRequestException(403, "Этот ресторан недоступен для редактирования.");
            if (reader.GetString(1) != version)
                throw new RestaurantDraftConflictException();
            restaurantId = reader.GetInt32(0);
        }

        await store.UpdateAsync(BookingTable.Restaurants, restaurantId, new
        {
            name = core.Name, description = core.Description, address = core.Address, phone = core.Phone,
            time_zone = core.TimeZone,
        }, token);
        await using (var command = store.Command("""
            DELETE FROM restaurant_weekly_hours WHERE restaurant_id = @restaurant;
            DELETE FROM restaurant_schedule_exceptions WHERE restaurant_id = @restaurant;
            """))
        {
            command.Parameters.AddWithValue("restaurant", restaurantId);
            await command.ExecuteNonQueryAsync(token);
        }
        await SaveHoursAsync(store, restaurantId, draft, token);
        if (!await store.UpdateAsync(BookingTable.BookingRules, restaurantId, rules, token))
        {
            rules["restaurant_id"] = restaurantId;
            await store.CreateAsync(BookingTable.BookingRules, rules, token);
        }

        await UpdateRoomsAsync(store, restaurantId, rooms, token);
        await UpdateHostessesAsync(store, restaurantId, hostesses, token);
        await store.CreateAsync(BookingTable.AuditLog,
            new { staff_user_id = staffId, object_type = "restaurant", object_id = restaurantId, action = "updated" }, token);

        var updated = await ReadForEditAsync(store, staffId, restaurantId, token)
            ?? throw new BookingRequestException(403, "Этот ресторан недоступен для редактирования.");
        await transaction.CommitAsync(token);
        return updated;
    }

    private static async Task UpdateRoomsAsync(BookingStore store, int restaurantId, RoomToSave[] rooms, CancellationToken token)
    {
        var existing = await ReadIdsAsync(store,
            "SELECT id FROM rooms WHERE restaurant_id = @id ORDER BY id FOR UPDATE", restaurantId, token);
        var removed = RemovedIds(existing, rooms.Select(room => room.Id), "зал");
        foreach (var id in removed)
            await store.DeleteAsync(BookingTable.Rooms, id, token);

        foreach (var room in rooms)
        {
            var roomId = room.Id ?? await store.CreateAsync(BookingTable.Rooms,
                new { restaurant_id = restaurantId, name = room.Name, floor_plan = room.Plan }, token);
            var existingTables = await ReadIdsAsync(store,
                "SELECT id FROM tables WHERE room_id = @id ORDER BY id FOR UPDATE", roomId, token);
            var removedTables = RemovedIds(existingTables, room.Tables.Select(table => table.Id), "стол");
            foreach (var id in removedTables)
                await store.DeleteAsync(BookingTable.Tables, id, token);

            foreach (var table in room.Tables)
            {
                var number = table.Number.ToString(CultureInfo.InvariantCulture);
                if (table.Id is { } id)
                {
                    await store.UpdateAsync(BookingTable.Tables, id,
                        new { table_number = number, max_guests = table.MaxGuests }, token);
                }
                else
                {
                    table.Geometry["table_id"] = await store.CreateAsync(BookingTable.Tables,
                        new { room_id = roomId, table_number = number, max_guests = table.MaxGuests }, token);
                }
            }
            await store.UpdateAsync(BookingTable.Rooms, roomId, new { name = room.Name, floor_plan = room.Plan }, token);
        }
    }

    private static async Task UpdateHostessesAsync(BookingStore store, int restaurantId, HostessToSave[] hostesses,
        CancellationToken token)
    {
        var existing = await ReadIdsAsync(store, """
            SELECT id FROM staff_users WHERE restaurant_id = @id AND role = 'hostess' AND NOT is_blocked
            ORDER BY id FOR UPDATE
            """, restaurantId, token);
        var removed = RemovedIds(existing, hostesses.Select(hostess => hostess.Id), "хостес");
        foreach (var id in removed)
        {
            // Staff referenced by audit entries must remain available to the audit log.
            await using var command = store.Command("""
                DELETE FROM auth_sessions WHERE staff_user_id = @id;
                DELETE FROM staff_users WHERE id = @id AND NOT EXISTS (SELECT 1 FROM audit_log WHERE staff_user_id = @id);
                UPDATE staff_users SET is_blocked = true WHERE id = @id;
                """);
            command.Parameters.AddWithValue("id", id);
            await command.ExecuteNonQueryAsync(token);
        }

        foreach (var hostess in hostesses)
        {
            if (hostess.Id is not { } id)
                continue;
            var fields = new Dictionary<string, object?>
            {
                ["full_name"] = hostess.FullName,
                ["email"] = hostess.Email,
            };
            if (hostess.Password is { } password)
                fields["password_hash"] = AccountStore.HashPassword(password);
            await store.UpdateAsync(BookingTable.StaffUsers, id, fields, token);
            if (hostess.Password is not null)
            {
                await using var command = store.Command("DELETE FROM auth_sessions WHERE staff_user_id = @id");
                command.Parameters.AddWithValue("id", id);
                await command.ExecuteNonQueryAsync(token);
            }
        }
        foreach (var hostess in hostesses.Where(hostess => hostess.Id is null))
            await CreateHostessAsync(store, restaurantId, hostess, token);
    }

    private static async Task<HashSet<int>> ReadIdsAsync(BookingStore store, string sql, int id, CancellationToken token)
    {
        await using var command = store.Command(sql);
        command.Parameters.AddWithValue("id", id);
        await using var reader = await command.ExecuteReaderAsync(token);
        var ids = new HashSet<int>();
        while (await reader.ReadAsync(token))
            ids.Add(reader.GetInt32(0));
        return ids;
    }

    private static HashSet<int> RemovedIds(HashSet<int> existing, IEnumerable<int?> submitted, string kind)
    {
        foreach (var id in submitted.OfType<int>())
        {
            if (!existing.Remove(id))
                throw new RestaurantDraftException($"Недоступный или повторяющийся объект «{kind}».");
        }
        return existing;
    }
}
