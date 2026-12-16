using System.Text.Json;
using Npgsql;
using NpgsqlTypes;

namespace Booking.Api.Database;

internal enum BookingTable
{
    Restaurants, WeeklyHours, ScheduleExceptions, BookingRules, Rooms, Tables,
    Guests, StaffUsers, Bookings, AuditLog, Notifications
}

internal sealed class BookingStore(NpgsqlConnection connection, NpgsqlTransaction? transaction = null)
{
    private sealed record Table(string Name, string Key, string[] Writable);

    private static readonly IReadOnlyDictionary<BookingTable, Table> Tables = new Dictionary<BookingTable, Table>
    {
        [BookingTable.Restaurants] = new("restaurants", "id",
            ["name", "description", "address", "phone", "time_zone", "creation_request_id", "creation_payload_hash", "owner_admin_id"]),
        [BookingTable.WeeklyHours] = new("restaurant_weekly_hours", "id",
            ["restaurant_id", "day_of_week", "opens_at", "closes_at", "is_closed"]),
        [BookingTable.ScheduleExceptions] = new("restaurant_schedule_exceptions", "id",
            ["restaurant_id", "schedule_date", "opens_at", "closes_at", "is_closed", "reason"]),
        [BookingTable.BookingRules] = new("booking_rules", "restaurant_id",
            ["restaurant_id", "slot_minutes", "min_duration_minutes", "max_duration_minutes", "buffer_minutes", "horizon_days",
             "lead_time_minutes", "late_wait_minutes", "auto_confirm", "reminder_hours"]),
        [BookingTable.Rooms] = new("rooms", "id", ["restaurant_id", "name", "is_closed", "floor_plan"]),
        [BookingTable.Tables] = new("tables", "id", ["room_id", "table_number", "max_guests", "features", "is_active"]),
        [BookingTable.Guests] = new("guests", "id", ["name", "phone", "email", "password_hash", "consent_at"]),
        [BookingTable.StaffUsers] = new("staff_users", "id",
            ["restaurant_id", "full_name", "email", "password_hash", "role", "is_blocked"]),
        [BookingTable.Bookings] = new("bookings", "id",
            ["booking_number", "table_id", "guest_id", "starts_at", "ends_at", "guest_count",
             "wishes", "status", "source", "cancellation_reason", "updated_at"]),
        [BookingTable.AuditLog] = new("audit_log", "id",
            ["occurred_at", "staff_user_id", "guest_id", "object_type", "object_id", "action"]),
        [BookingTable.Notifications] = new("notifications", "id",
            ["booking_id", "type", "channel", "message", "created_at"]),
    };

    public async Task<int> CreateAsync(BookingTable table, object row, CancellationToken cancellationToken)
    {
        return (await InsertAsync(table, row, false, cancellationToken))!.Value;
    }

    public Task<int?> TryCreateRestaurantAsync(object row, CancellationToken cancellationToken) =>
        InsertAsync(BookingTable.Restaurants, row, true, cancellationToken);

    private async Task<int?> InsertAsync(BookingTable kind, object row, bool ignoreExistingRequest, CancellationToken token)
    {
        var table = Tables[kind];
        var (json, columns) = PrepareRow(table, row, update: false);
        var names = string.Join(", ", columns);
        var conflict = ignoreExistingRequest ? "ON CONFLICT (creation_request_id) DO NOTHING" : "";
        await using var command = Command($"""
            INSERT INTO public.{table.Name} ({names})
            SELECT {names} FROM json_populate_record(NULL::public.{table.Name}, @row)
            {conflict}
            RETURNING {table.Key}
            """);
        command.Parameters.AddWithValue("row", NpgsqlDbType.Json, json);
        return (int?)await command.ExecuteScalarAsync(token);
    }

    public async Task<JsonElement?> ReadAsync(BookingTable kind, int id, CancellationToken token)
    {
        var table = Tables[kind];
        await using var command = Command(
            $"SELECT row_to_json(t)::text FROM public.{table.Name} AS t WHERE t.{table.Key} = @id");
        command.Parameters.AddWithValue("id", id);
        return await command.ExecuteScalarAsync(token) is string json ? Parse(json) : null;
    }

    public async Task<List<JsonElement>> ListAsync(BookingTable kind, int afterId, int limit, CancellationToken token)
    {
        var table = Tables[kind];
        await using var command = Command($"""
            SELECT row_to_json(t)::text FROM public.{table.Name} AS t
            WHERE t.{table.Key} > @after_id ORDER BY t.{table.Key} LIMIT @limit
            """);
        command.Parameters.AddWithValue("after_id", afterId);
        command.Parameters.AddWithValue("limit", Math.Clamp(limit, 1, 200));
        await using var reader = await command.ExecuteReaderAsync(token);
        var rows = new List<JsonElement>();
        while (await reader.ReadAsync(token))
            rows.Add(Parse(reader.GetString(0)));
        return rows;
    }

    public async Task<bool> UpdateAsync(BookingTable kind, int id, object row, CancellationToken token)
    {
        var table = Tables[kind];
        var (json, columns) = PrepareRow(table, row, update: true);
        var assignments = string.Join(", ", columns.Select(column => $"{column} = src.{column}"));
        await using var command = Command($"""
            UPDATE public.{table.Name} AS t SET {assignments}
            FROM json_populate_record(NULL::public.{table.Name}, @row) AS src
            WHERE t.{table.Key} = @id
            """);
        command.Parameters.AddWithValue("id", id);
        command.Parameters.AddWithValue("row", NpgsqlDbType.Json, json);
        return await command.ExecuteNonQueryAsync(token) == 1;
    }

    public async Task<bool> DeleteAsync(BookingTable kind, int id, CancellationToken token)
    {
        var table = Tables[kind];
        await using var command = Command($"DELETE FROM public.{table.Name} WHERE {table.Key} = @id");
        command.Parameters.AddWithValue("id", id);
        return await command.ExecuteNonQueryAsync(token) == 1;
    }

    internal NpgsqlCommand Command(string sql) => new(sql, connection, transaction);

    private static (string Json, string[] Columns) PrepareRow(Table table, object row, bool update)
    {
        var value = JsonSerializer.SerializeToElement(row);
        var columns = value.EnumerateObject().Select(property => property.Name).ToArray();
        if (columns.Length == 0 || columns.Any(column => !table.Writable.Contains(column)
            || (update && column == table.Key)))
        {
            throw new ArgumentException($"Invalid writable columns for {table.Name}.", nameof(row));
        }
        return (value.GetRawText(), columns);
    }

    private static JsonElement Parse(string json)
    {
        using var document = JsonDocument.Parse(json);
        return document.RootElement.Clone();
    }
}
