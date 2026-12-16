using System.Globalization;
using Npgsql;

namespace Booking.Api.Database;

internal sealed class GuestBookingStore(NpgsqlDataSource database)
{
    public async Task<IReadOnlyList<VisitSlot>> ListSlotsAsync(int restaurantId, int tableId, DateOnly date, CancellationToken token)
    {
        await using var connection = await database.OpenConnectionAsync(token);
        var rules = await ReadRulesAsync(connection, null, restaurantId, tableId, token);
        return await FindFreeSlotsAsync(connection, null, rules, tableId, date, token);
    }

    public async Task<IReadOnlyList<AvailableTable>> SearchTablesAsync(int restaurantId, DateOnly date,
        TimeOnly from, TimeOnly to, int guestCount, CancellationToken token)
    {
        if (guestCount is < 1 or > 20)
            throw new BookingRequestException(400, "Укажите от 1 до 20 гостей.");
        if (from >= to)
            throw new BookingRequestException(400, "Конец интервала должен быть позже начала.");

        await using var connection = await database.OpenConnectionAsync(token);
        TableRules rules;
        await using (var command = new NpgsqlCommand("""
            SELECT r.time_zone, 0::smallint, rules.slot_minutes, rules.min_duration_minutes, rules.max_duration_minutes,
                rules.buffer_minutes, rules.lead_time_minutes, rules.horizon_days, rules.auto_confirm, r.id
            FROM restaurants r JOIN booking_rules rules ON rules.restaurant_id = r.id WHERE r.id = @restaurant
            """, connection))
        {
            command.Parameters.AddWithValue("restaurant", restaurantId);
            await using var reader = await command.ExecuteReaderAsync(token);
            if (!await reader.ReadAsync(token))
                throw new BookingRequestException(404, "Бронирование в этом ресторане недоступно.");
            rules = ReadTableRules(reader);
        }

        var slots = await ReadScheduledSlotsAsync(connection, null, rules, date, token);
        var start = BoundaryUtc(date.ToDateTime(from), rules.TimeZone);
        var end = BoundaryUtc(date.ToDateTime(to), rules.TimeZone);
        var lastStart = end.AddMinutes(-rules.MinDurationMinutes);
        var candidates = slots.Where(slot => slot.StartsAt >= start && slot.StartsAt <= lastStart)
            .ToDictionary(slot => slot.StartsAt, slot => slot.Label);
        if (candidates.Count == 0)
            return [];

        await using var available = new NpgsqlCommand("""
            SELECT t.id, t.table_number, t.max_guests, room.id, room.name,
                array_agg(candidate.starts_at ORDER BY candidate.starts_at)
            FROM rooms room JOIN tables t ON t.room_id = room.id
            CROSS JOIN unnest(@starts) AS candidate(starts_at)
            WHERE room.restaurant_id = @restaurant AND NOT room.is_closed
                AND t.is_active AND t.max_guests >= @guests
                AND NOT EXISTS (
                    SELECT 1 FROM bookings b
                    WHERE b.table_id = t.id AND b.status IN ('pending', 'confirmed', 'arrived')
                        AND b.starts_at < candidate.starts_at + make_interval(mins => @duration) + make_interval(mins => @buffer)
                        AND b.ends_at + make_interval(mins => b.buffer_minutes) > candidate.starts_at
                )
            GROUP BY room.id, t.id
            ORDER BY room.id, t.max_guests, t.id
            """, connection);
        available.Parameters.AddWithValue("restaurant", restaurantId);
        available.Parameters.AddWithValue("guests", guestCount);
        available.Parameters.AddWithValue("starts", candidates.Keys.ToArray());
        available.Parameters.AddWithValue("duration", rules.MinDurationMinutes);
        available.Parameters.AddWithValue("buffer", rules.BufferMinutes);
        await using var results = await available.ExecuteReaderAsync(token);
        var tables = new List<AvailableTable>();
        while (await results.ReadAsync(token))
        {
            var times = results.GetFieldValue<DateTime[]>(5);
            tables.Add(new(results.GetInt32(0), results.GetString(1), results.GetInt16(2),
                results.GetInt32(3), results.GetString(4), times.Select(time => new AvailableStart(time, candidates[time])).ToArray()));
        }
        return tables;
    }

    public async Task<GuestBookingReceipt> BookAsync(int restaurantId, int guestId, GuestBookingRequest request, CancellationToken token)
    {
        if (request.RequestId == Guid.Empty || request.GuestCount is < 1 or > 20
            || request.Comment is { } comment && (comment.Length > 500 || comment.Contains('\0')))
            throw new BookingRequestException(400, "Проверьте число гостей и комментарий (до 500 символов).");
        if (request.DurationMinutes < 1)
            throw new BookingRequestException(400, "Укажите длительность брони в минутах.");

        var wishes = request.Comment?.Trim() ?? "";
        var number = $"B-{request.RequestId:N}";
        var startsAt = request.StartsAt.UtcDateTime;
        await using var connection = await database.OpenConnectionAsync(token);
        await using var transaction = await connection.BeginTransactionAsync(token);

        await LockGuestAsync(connection, transaction, guestId, token);

        await using (var command = new NpgsqlCommand("""
            SELECT b.status::text, r.restaurant_id = @restaurant AND b.guest_id = @guest
                AND b.table_id = @table AND b.starts_at = @start AND b.guest_count = @count
                AND b.ends_at = b.starts_at + make_interval(mins => @duration)
                AND coalesce(b.wishes, '') = @wishes
            FROM bookings b JOIN tables t ON t.id = b.table_id JOIN rooms r ON r.id = t.room_id
            WHERE b.booking_number = @number
            """, connection, transaction))
        {
            command.Parameters.AddWithValue("restaurant", restaurantId);
            command.Parameters.AddWithValue("guest", guestId);
            command.Parameters.AddWithValue("table", request.TableId);
            command.Parameters.AddWithValue("start", startsAt);
            command.Parameters.AddWithValue("duration", request.DurationMinutes);
            command.Parameters.AddWithValue("count", request.GuestCount);
            command.Parameters.AddWithValue("wishes", wishes);
            command.Parameters.AddWithValue("number", number);
            await using var reader = await command.ExecuteReaderAsync(token);
            if (await reader.ReadAsync(token))
            {
                if (reader.IsDBNull(1) || !reader.GetBoolean(1))
                    throw new BookingRequestException(409, "Этот запрос уже использован. Отправьте форму заново.");
                return new(number, reader.GetString(0));
            }
        }

        var rules = await ReadRulesAsync(connection, transaction, restaurantId, request.TableId, token);
        if (request.GuestCount > rules.MaxGuests)
            throw new BookingRequestException(400, $"За этим столом помещается до {rules.MaxGuests} гостей.");
        await RequireSlotAsync(connection, transaction, rules, request.TableId, request.Date, startsAt,
            request.DurationMinutes, token);
        await CheckGuestLimitAsync(connection, transaction, guestId, request.Date, rules.TimeZone, token);

        var status = rules.AutoConfirm ? "confirmed" : "pending";
        await using (var command = new NpgsqlCommand("""
            WITH created AS (
                INSERT INTO bookings (booking_number, table_id, guest_id, starts_at, ends_at, guest_count, wishes, status, source)
                VALUES (@number, @table, @guest, @start, @end, @count, nullif(@wishes, ''), @status::booking_status, 'online')
                RETURNING id
            )
            INSERT INTO audit_log (guest_id, object_type, object_id, action)
            SELECT @guest, 'booking', id, 'created' FROM created
            """, connection, transaction))
        {
            command.Parameters.AddWithValue("number", number);
            command.Parameters.AddWithValue("table", request.TableId);
            command.Parameters.AddWithValue("guest", guestId);
            command.Parameters.AddWithValue("start", startsAt);
            command.Parameters.AddWithValue("end", startsAt.AddMinutes(request.DurationMinutes));
            command.Parameters.AddWithValue("count", request.GuestCount);
            command.Parameters.AddWithValue("wishes", wishes);
            command.Parameters.AddWithValue("status", status);
            await command.ExecuteNonQueryAsync(token);
        }
        await transaction.CommitAsync(token);
        return new(number, status);
    }

    internal static async Task CheckRescheduleAsync(NpgsqlConnection connection, NpgsqlTransaction transaction,
        int restaurantId, int tableId, int bookingId, int? guestId, DateTime oldStart, DateTime start,
        int duration, CancellationToken token)
    {
        var rules = await ReadRulesAsync(connection, transaction, restaurantId, tableId, token);
        var date = DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(start, rules.TimeZone));
        await RequireSlotAsync(connection, transaction, rules, tableId, date, start, duration, token, bookingId,
            enforceLeadTime: start != oldStart);

        if (guestId is { } guest && date != DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(oldStart, rules.TimeZone)))
            await CheckGuestLimitAsync(connection, transaction, guest, date, rules.TimeZone, token, bookingId);
    }

    private static async Task RequireSlotAsync(NpgsqlConnection connection, NpgsqlTransaction transaction,
        TableRules rules, int tableId, DateOnly date, DateTime startsAt, int duration, CancellationToken token,
        int? bookingId = null, bool enforceLeadTime = true)
    {
        if (duration < rules.MinDurationMinutes || duration > rules.MaxDurationMinutes)
            throw new BookingRequestException(400,
                $"Допустимая длительность брони от {rules.MinDurationMinutes} до {rules.MaxDurationMinutes} мин.");

        var slots = await FindFreeSlotsAsync(connection, transaction, rules, tableId, date, token, bookingId, enforceLeadTime);
        var slot = slots.FirstOrDefault(candidate => candidate.StartsAt == startsAt)
            ?? throw new BookingRequestException(409, "Выбранное время больше недоступно. Выберите другое время.");
        if (duration > slot.MaxDurationMinutes)
            throw new BookingRequestException(409, "На выбранное время можно забронировать стол на меньший срок.");
    }

    internal static async Task LockGuestAsync(NpgsqlConnection connection, NpgsqlTransaction transaction,
        int guestId, CancellationToken token)
    {
        await using var command = new NpgsqlCommand("SELECT pg_advisory_xact_lock(19247, @guest)", connection, transaction);
        command.Parameters.AddWithValue("guest", guestId);
        await command.ExecuteNonQueryAsync(token);
    }

    private static async Task CheckGuestLimitAsync(NpgsqlConnection connection, NpgsqlTransaction transaction,
        int guestId, DateOnly date, TimeZoneInfo zone, CancellationToken token, int? bookingId = null)
    {
        await using var command = new NpgsqlCommand("""
            SELECT count(*) FROM bookings WHERE guest_id = @guest AND starts_at >= @from AND starts_at < @until
                AND status IN ('pending', 'confirmed', 'arrived') AND id IS DISTINCT FROM @excluded
            """, connection, transaction);
        command.Parameters.AddWithValue("guest", guestId);
        command.Parameters.AddWithValue("from", BoundaryUtc(date, zone));
        command.Parameters.AddWithValue("until", BoundaryUtc(date.AddDays(1), zone));
        command.Parameters.Add(new NpgsqlParameter<int?>("excluded", bookingId));
        if ((long)(await command.ExecuteScalarAsync(token))! >= 3)
            throw new BookingRequestException(422, "На эту дату уже есть три активные брони.");
    }

    private static async Task<TableRules> ReadRulesAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction,
        int restaurantId, int tableId, CancellationToken token)
    {
        const string query = """
            SELECT r.time_zone, t.max_guests, rules.slot_minutes, rules.min_duration_minutes, rules.max_duration_minutes,
                rules.buffer_minutes, rules.lead_time_minutes, rules.horizon_days, rules.auto_confirm, r.id
            FROM tables t
            JOIN rooms room ON room.id = t.room_id
            JOIN restaurants r ON r.id = room.restaurant_id
            JOIN booking_rules rules ON rules.restaurant_id = r.id
            WHERE t.id = @table AND r.id = @restaurant AND t.is_active AND NOT room.is_closed
            """;
        var sql = transaction is null ? query : query + " FOR SHARE OF t, room, rules";
        await using var command = new NpgsqlCommand(sql, connection, transaction);
        command.Parameters.AddWithValue("table", tableId);
        command.Parameters.AddWithValue("restaurant", restaurantId);
        await using var reader = await command.ExecuteReaderAsync(token);
        if (!await reader.ReadAsync(token))
            throw new BookingRequestException(404, "Этот стол недоступен для бронирования.");
        return ReadTableRules(reader);
    }

    private static TableRules ReadTableRules(NpgsqlDataReader reader) =>
        new(reader.GetInt32(9), ResolveTimeZone(reader.GetString(0)), reader.GetInt16(1), reader.GetInt32(2),
            reader.GetInt32(3), reader.GetInt32(4), reader.GetInt32(5), reader.GetInt32(6), reader.GetInt32(7), reader.GetBoolean(8));

    private static async Task<VisitSlot[]> ReadScheduledSlotsAsync(NpgsqlConnection connection,
        NpgsqlTransaction? transaction, TableRules rules, DateOnly date, CancellationToken token, bool enforceLeadTime = true)
    {
        var now = DateTime.UtcNow;
        var (today, lastDate) = DateRange(rules.TimeZone, rules.HorizonDays, now);
        if (date < today || date > lastDate)
            throw new BookingRequestException(400, "Выберите дату в пределах доступного периода.");

        List<VisitSlot> slots = [];
        await using (var command = new NpgsqlCommand("""
            SELECT day.business_date,
                CASE WHEN exception.id IS NULL THEN weekly.opens_at ELSE exception.opens_at END,
                CASE WHEN exception.id IS NULL THEN weekly.closes_at ELSE exception.closes_at END
            FROM (VALUES (@date), (@previous)) AS day(business_date)
            LEFT JOIN restaurant_schedule_exceptions exception
                ON exception.restaurant_id = @restaurant AND exception.schedule_date = day.business_date
            LEFT JOIN restaurant_weekly_hours weekly
                ON weekly.restaurant_id = @restaurant AND weekly.day_of_week = extract(isodow FROM day.business_date)
            WHERE NOT coalesce(exception.is_closed, weekly.is_closed, true)
            """, connection, transaction))
        {
            command.Parameters.AddWithValue("date", date);
            command.Parameters.AddWithValue("previous", date.AddDays(-1));
            command.Parameters.AddWithValue("restaurant", rules.RestaurantId);
            await using var reader = await command.ExecuteReaderAsync(token);
            while (await reader.ReadAsync(token))
            {
                if (reader.IsDBNull(1) || reader.IsDBNull(2))
                    continue;
                var businessDate = reader.GetFieldValue<DateOnly>(0);
                var opens = reader.GetFieldValue<TimeOnly>(1);
                var closes = reader.GetFieldValue<TimeOnly>(2);
                var opening = businessDate.ToDateTime(opens);
                var closing = (closes < opens ? businessDate.AddDays(1) : businessDate).ToDateTime(closes);
                var closingUtc = BoundaryUtc(closing, rules.TimeZone);
                var until = date.AddDays(1).ToDateTime(TimeOnly.MinValue);
                var minimumStart = enforceLeadTime ? now.AddMinutes(rules.LeadTimeMinutes) : DateTime.MinValue;

                for (var minute = 0L; minute < (closing - opening).TotalMinutes && minute < (until - opening).TotalMinutes;
                     minute += rules.SlotMinutes)
                {
                    var local = opening.AddMinutes(minute);
                    if (DateOnly.FromDateTime(local) != date || rules.TimeZone.IsInvalidTime(local))
                        continue;
                    var start = TimeZoneInfo.ConvertTimeToUtc(local, rules.TimeZone);
                    var maximum = (int)Math.Min(rules.MaxDurationMinutes, Math.Floor((closingUtc - start).TotalMinutes));
                    if (start >= minimumStart && maximum >= rules.MinDurationMinutes)
                        slots.Add(new(start, rules.MinDurationMinutes, maximum, local.ToString("HH:mm", CultureInfo.InvariantCulture)));
                }
            }
        }

        return slots.OrderBy(slot => slot.StartsAt).ThenByDescending(slot => slot.MaxDurationMinutes)
            .DistinctBy(slot => slot.StartsAt).ToArray();
    }

    private static async Task<IReadOnlyList<VisitSlot>> FindFreeSlotsAsync(NpgsqlConnection connection,
        NpgsqlTransaction? transaction, TableRules rules, int tableId, DateOnly date, CancellationToken token,
        int? bookingId = null, bool enforceLeadTime = true)
    {
        var ordered = await ReadScheduledSlotsAsync(connection, transaction, rules, date, token, enforceLeadTime);
        if (ordered.Length == 0)
            return [];
        await using var busy = new NpgsqlCommand("""
            SELECT starts_at, ends_at + make_interval(mins => buffer_minutes) FROM bookings
            WHERE table_id = @table AND status IN ('pending', 'confirmed', 'arrived')
                AND id IS DISTINCT FROM @excluded
                AND starts_at < @until + make_interval(mins => @buffer)
                AND ends_at + make_interval(mins => buffer_minutes) > @from
            ORDER BY starts_at
            """, connection, transaction);
        busy.Parameters.AddWithValue("table", tableId);
        busy.Parameters.AddWithValue("from", ordered[0].StartsAt);
        busy.Parameters.AddWithValue("until", ordered.Max(slot => slot.StartsAt.AddMinutes(slot.MaxDurationMinutes)));
        busy.Parameters.AddWithValue("buffer", rules.BufferMinutes);
        busy.Parameters.Add(new NpgsqlParameter<int?>("excluded", bookingId));
        await using var reservations = await busy.ExecuteReaderAsync(token);
        var unavailable = new List<(DateTime Start, DateTime End)>();
        while (await reservations.ReadAsync(token))
            unavailable.Add((reservations.GetDateTime(0), reservations.GetDateTime(1)));
        var free = new List<VisitSlot>();
        var next = 0;
        foreach (var slot in ordered)
        {
            while (next < unavailable.Count && unavailable[next].End <= slot.StartsAt)
                next++;

            var maximum = slot.MaxDurationMinutes;
            if (next < unavailable.Count)
            {
                var beforeNext = Math.Floor((unavailable[next].Start - slot.StartsAt).TotalMinutes) - rules.BufferMinutes;
                if (beforeNext < slot.MinDurationMinutes)
                    continue;
                maximum = (int)Math.Min(maximum, beforeNext);
            }
            free.Add(slot with { MaxDurationMinutes = maximum });
        }
        return free;
    }

    internal static TimeZoneInfo ResolveTimeZone(string id) =>
        TimeZoneInfo.TryFindSystemTimeZoneById(id, out var zone) ? zone :
            throw new BookingRequestException(503, "Часовой пояс ресторана настроен неверно.");

    internal static (DateOnly Today, DateOnly LastDate) DateRange(TimeZoneInfo zone, int horizon, DateTime? now = null)
    {
        var today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(now ?? DateTime.UtcNow, zone));
        var maxHorizon = DateOnly.MaxValue.DayNumber - today.DayNumber - 2;
        return (today, today.AddDays(Math.Min(horizon, maxHorizon)));
    }

    internal static DateTime BoundaryUtc(DateOnly date, TimeZoneInfo zone) =>
        BoundaryUtc(date.ToDateTime(TimeOnly.MinValue), zone);

    internal static DateTime BoundaryUtc(DateTime time, TimeZoneInfo zone)
    {
        while (zone.IsInvalidTime(time))
            time = time.AddMinutes(1);
        return TimeZoneInfo.ConvertTimeToUtc(time, zone);
    }

    private sealed record TableRules(int RestaurantId, TimeZoneInfo TimeZone, int MaxGuests, int SlotMinutes,
        int MinDurationMinutes, int MaxDurationMinutes, int BufferMinutes, int LeadTimeMinutes,
        int HorizonDays, bool AutoConfirm);
}

internal sealed record GuestBookingRequest(Guid RequestId, int TableId, DateOnly Date, DateTimeOffset StartsAt,
    int DurationMinutes, int GuestCount, string? Comment);
internal sealed record GuestBookingReceipt(string Number, string Status);
internal sealed record VisitSlot(DateTime StartsAt, int MinDurationMinutes, int MaxDurationMinutes, string Label);
internal sealed record AvailableTable(int Id, string Number, int MaxGuests, int RoomId, string RoomName,
    IReadOnlyList<AvailableStart> Starts);
internal sealed record AvailableStart(DateTime StartsAt, string Label);
internal sealed class BookingRequestException(int statusCode, string message) : Exception(message)
{
    public int StatusCode { get; } = statusCode;
}
