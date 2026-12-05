using Npgsql;

namespace Booking.Api.Database;

internal sealed class HostessStore(NpgsqlDataSource database)
{
    public async Task<HostessDashboard> ReadAsync(int restaurantId, DateOnly? requestedDate, CancellationToken token)
    {
        await using var connection = await database.OpenConnectionAsync(token);
        string restaurant;
        TimeZoneInfo zone;
        await using (var command = new NpgsqlCommand("SELECT name, time_zone FROM restaurants WHERE id = @id", connection))
        {
            command.Parameters.AddWithValue("id", restaurantId);
            await using var reader = await command.ExecuteReaderAsync(token);
            if (!await reader.ReadAsync(token))
                throw new BookingRequestException(404, "Ресторан не найден.");

            restaurant = reader.GetString(0);
            zone = GuestBookingStore.ResolveTimeZone(reader.GetString(1));
        }

        var date = requestedDate ?? GuestBookingStore.DateRange(zone, 0).Today;
        if (date == DateOnly.MaxValue)
            throw new BookingRequestException(400, "Выберите другую дату.");

        await using var query = new NpgsqlCommand(RestaurantRooms.Query + "\n" + """
            SELECT b.id, b.booking_number, room.id, room.name, t.id, t.table_number, t.max_guests,
                b.starts_at, b.ends_at, b.guest_count, b.wishes, b.status::text, b.updated_at, g.name, g.phone
            FROM bookings b
            JOIN tables t ON t.id = b.table_id
            JOIN rooms room ON room.id = t.room_id
            LEFT JOIN guests g ON g.id = b.guest_id
            WHERE room.restaurant_id = @id AND b.starts_at < @until AND b.ends_at > @from
                AND b.status NOT IN ('cancelled_by_guest', 'cancelled_by_staff')
            ORDER BY b.starts_at, b.id;
            """, connection);
        query.Parameters.AddWithValue("id", restaurantId);
        query.Parameters.AddWithValue("includeClosed", true);
        query.Parameters.AddWithValue("from", GuestBookingStore.BoundaryUtc(date, zone));
        query.Parameters.AddWithValue("until", GuestBookingStore.BoundaryUtc(date.AddDays(1), zone));

        await using var results = await query.ExecuteReaderAsync(token);
        var rooms = await RestaurantRooms.ReadAsync(results, token);
        await results.NextResultAsync(token);
        var bookings = new List<HostessBooking>();
        while (await results.ReadAsync(token))
        {
            var start = results.GetDateTime(7);
            var end = results.GetDateTime(8);
            bookings.Add(new(results.GetInt32(0), results.GetString(1), results.GetInt32(2), results.GetString(3),
                results.GetInt32(4), results.GetString(5), results.GetInt16(6),
                TimeZoneInfo.ConvertTimeFromUtc(start, zone), TimeZoneInfo.ConvertTimeFromUtc(end, zone),
                (int)Math.Round((end - start).TotalMinutes), results.GetInt16(9), OptionalText(results, 10),
                results.GetString(11), results.GetDateTime(12), OptionalText(results, 13), OptionalText(results, 14)));
        }
        return new(restaurant, date, rooms, bookings);
    }

    public async Task ChangeAsync(int restaurantId, int staffId, int bookingId, HostessBookingChange request, CancellationToken token)
    {
        await using var connection = await database.OpenConnectionAsync(token);
        await using var transaction = await connection.BeginTransactionAsync(token);
        var booking = await LockBookingAsync(connection, transaction, restaurantId, bookingId, token);
        if (request.Version.UtcDateTime != booking.Version)
            throw new BookingRequestException(409, "Бронь уже изменилась. Откройте её заново.");
        if (booking.Status is not ("pending" or "confirmed"))
            throw new BookingRequestException(409, "Эту бронь уже нельзя изменить.");

        var status = booking.Status;
        var start = booking.Start;
        var end = booking.End;
        var guests = booking.GuestCount;
        var comment = booking.Comment;
        string? reason = null;
        string auditAction;
        switch (request.Action)
        {
            case "confirm" when status == "pending":
                status = "confirmed";
                auditAction = "confirmed";
                break;
            case "cancel":
                reason = request.Reason?.Trim();
                if (string.IsNullOrEmpty(reason) || reason.Length > 500 || reason.Contains('\0'))
                    throw new BookingRequestException(400, "Укажите причину отмены (до 500 символов).");
                status = "cancelled_by_staff";
                auditAction = "cancelled";
                break;
            case "edit":
                if (request.GuestCount is not { } guestCount || guestCount < 1 || guestCount > booking.MaxGuests
                    || request.Comment is { } text && (text.Length > 500 || text.Contains('\0')))
                    throw new BookingRequestException(400, $"Укажите от 1 до {booking.MaxGuests} гостей и комментарий до 500 символов.");
                guests = guestCount;
                comment = request.Comment?.Trim() ?? "";

                if (request.StartsAtLocal is { } local)
                {
                    if (local.Kind != DateTimeKind.Unspecified || booking.Zone.IsInvalidTime(local))
                        throw new BookingRequestException(400, "Выберите действительное местное время ресторана.");
                    start = TimeZoneInfo.ConvertTimeToUtc(local, booking.Zone);
                }

                if (start != booking.Start || request.DurationMinutes is not null)
                {
                    var duration = request.DurationMinutes ?? (int)Math.Round((end - booking.Start).TotalMinutes);
                    if (booking.GuestId is { } guestId)
                        await GuestBookingStore.LockGuestAsync(connection, transaction, guestId, token);
                    await GuestBookingStore.CheckRescheduleAsync(connection, transaction, restaurantId, booking.TableId,
                        bookingId, booking.GuestId, booking.Start, start, duration, token);
                    end = start.AddMinutes(duration);
                }
                auditAction = start == booking.Start && end == booking.End ? "updated" : "rescheduled";
                break;
            default:
                throw new BookingRequestException(400, "Действие недоступно для этой брони.");
        }

        await using var update = new NpgsqlCommand("""
            UPDATE bookings SET status = @status::booking_status, starts_at = @start, ends_at = @end,
                guest_count = @guests, wishes = nullif(@comment, ''), cancellation_reason = nullif(@reason, ''),
                updated_at = clock_timestamp()
            WHERE id = @booking;
            INSERT INTO audit_log (staff_user_id, object_type, object_id, action)
            VALUES (@staff, 'booking', @booking, @action);
            """, connection, transaction);
        update.Parameters.AddWithValue("status", status);
        update.Parameters.AddWithValue("start", start);
        update.Parameters.AddWithValue("end", end);
        update.Parameters.AddWithValue("guests", guests);
        update.Parameters.AddWithValue("comment", comment);
        update.Parameters.AddWithValue("reason", reason ?? "");
        update.Parameters.AddWithValue("booking", bookingId);
        update.Parameters.AddWithValue("staff", staffId);
        update.Parameters.AddWithValue("action", auditAction);
        await update.ExecuteNonQueryAsync(token);
        await transaction.CommitAsync(token);
    }

    private static async Task<EditableBooking> LockBookingAsync(NpgsqlConnection connection, NpgsqlTransaction transaction,
        int restaurantId, int bookingId, CancellationToken token)
    {
        await using var command = new NpgsqlCommand("""
            SELECT b.status::text, b.starts_at, b.ends_at, b.updated_at, b.guest_count, b.wishes,
                b.table_id, b.guest_id, t.max_guests, r.time_zone
            FROM bookings b
            JOIN tables t ON t.id = b.table_id JOIN rooms room ON room.id = t.room_id
            JOIN restaurants r ON r.id = room.restaurant_id
            WHERE b.id = @booking AND r.id = @restaurant
            FOR UPDATE OF b
            """, connection, transaction);
        command.Parameters.AddWithValue("booking", bookingId);
        command.Parameters.AddWithValue("restaurant", restaurantId);
        await using var reader = await command.ExecuteReaderAsync(token);
        if (!await reader.ReadAsync(token))
            throw new BookingRequestException(404, "Бронь не найдена.");
        return new(reader.GetString(0), reader.GetDateTime(1), reader.GetDateTime(2), reader.GetDateTime(3),
            reader.GetInt16(4), OptionalText(reader, 5) ?? "", reader.GetInt32(6),
            reader.IsDBNull(7) ? null : reader.GetInt32(7), reader.GetInt16(8),
            GuestBookingStore.ResolveTimeZone(reader.GetString(9)));
    }

    private static string? OptionalText(NpgsqlDataReader reader, int column) =>
        reader.IsDBNull(column) ? null : reader.GetString(column);

    private sealed record EditableBooking(string Status, DateTime Start, DateTime End, DateTime Version,
        int GuestCount, string Comment, int TableId, int? GuestId, int MaxGuests, TimeZoneInfo Zone);
}

internal sealed record HostessDashboard(string Restaurant, DateOnly Date, IReadOnlyList<RestaurantRoom> Rooms,
    IReadOnlyList<HostessBooking> Bookings);
internal sealed record HostessBooking(int Id, string Number, int RoomId, string Room, int TableId, string TableNumber,
    int MaxGuests, DateTime StartsAtLocal, DateTime EndsAtLocal, int DurationMinutes, int GuestCount,
    string? Comment, string Status, DateTime Version, string? GuestName, string? GuestPhone);
internal sealed record HostessBookingChange(string? Action, DateTimeOffset Version, DateTime? StartsAtLocal,
    int? DurationMinutes, int? GuestCount, string? Comment, string? Reason);
