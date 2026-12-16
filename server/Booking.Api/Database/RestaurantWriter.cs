using System.Globalization;
using System.Net.Mail;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Npgsql;

namespace Booking.Api.Database;

internal sealed record RestaurantDraft(
    Guid RequestId, string? Name, string? Description, string? Address, string? Phone, string? TimeZone,
    HoursDraft[]? Weekly, ExceptionDraft[]? Exceptions, RulesDraft? BookingRules, RoomDraft[]? Rooms,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] HostessDraft[]? Hostesses = null);

internal sealed record HoursDraft(string? OpensAt, string? ClosesAt, bool Closed);
internal sealed record ExceptionDraft(DateOnly Date, string? OpensAt, string? ClosesAt, bool Closed, string? Reason);
internal sealed record RulesDraft(int? SlotMinutes, int? MinDurationMinutes, int? MaxDurationMinutes, int? BufferMinutes,
    int? LeadTimeMinutes, int? LateWaitMinutes, bool AutoConfirm);
internal sealed record RoomDraft(string? Name, JsonElement Plan,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? DbId = null);
internal sealed record HostessDraft(string? Email, string? Password,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? FullName = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? Id = null);

internal sealed class RestaurantDraftException(string message) : Exception(message);
internal sealed class RestaurantDraftConflictException : Exception;

internal sealed partial class RestaurantWriter(NpgsqlDataSource dataSource)
{
    private sealed record RoomToSave(string Name, JsonObject Plan, TableToSave[] Tables, int? Id);
    private sealed record TableToSave(JsonObject Geometry, int Number, int MaxGuests, int? Id);
    private sealed record HostessToSave(string Email, string? Password, string? FullName, int? Id);
    private sealed record CoreFields(string Name, string? Description, string Address, string Phone, string TimeZone);

    private static CoreFields PrepareCore(RestaurantDraft draft)
    {
        var name = Required(draft.Name, "название ресторана", 100);
        var address = Required(draft.Address, "адрес ресторана");
        var phone = Required(draft.Phone, "телефон ресторана");
        var timeZone = Required(draft.TimeZone, "часовой пояс");
        if (!TimeZoneInfo.TryFindSystemTimeZoneById(timeZone, out _))
            throw new RestaurantDraftException("Укажите действительный часовой пояс, например Europe/Samara.");
        if (TimeZoneInfo.TryConvertWindowsIdToIanaId(timeZone, out var ianaId))
            timeZone = ianaId;
        return new(name, NullIfBlank(draft.Description), address, phone, timeZone);
    }

    private static async Task SaveHoursAsync(BookingStore store, int restaurantId, RestaurantDraft draft, CancellationToken token)
    {
        if (draft.Weekly is not { Length: 7 } || draft.Weekly.Any(day => day is null))
            throw new RestaurantDraftException("Нужно задать расписание на все семь дней недели.");
        var exceptions = draft.Exceptions ?? [];
        if (exceptions.Any(day => day is null || day.Date == default)
            || exceptions.Select(day => day.Date).Distinct().Count() != exceptions.Length)
            throw new RestaurantDraftException("Укажите разные даты для исключений из расписания.");
        for (var index = 0; index < draft.Weekly.Length; index++)
        {
            var day = draft.Weekly[index];
            var (open, close) = ParseHours(day.OpensAt, day.ClosesAt, day.Closed);
            await store.CreateAsync(BookingTable.WeeklyHours, new
            {
                restaurant_id = restaurantId, day_of_week = index + 1, opens_at = open, closes_at = close, is_closed = day.Closed,
            }, token);
        }
        foreach (var day in exceptions)
        {
            var (open, close) = ParseHours(day.OpensAt, day.ClosesAt, day.Closed);
            await store.CreateAsync(BookingTable.ScheduleExceptions, new
            {
                restaurant_id = restaurantId, schedule_date = day.Date, opens_at = open, closes_at = close,
                is_closed = day.Closed, reason = Required(day.Reason, "причину исключения из расписания"),
            }, token);
        }
    }

    public async Task<int> SaveAsync(RestaurantDraft draft, int ownerId, CancellationToken token)
    {
        var core = PrepareCore(draft);
        if (draft.RequestId == Guid.Empty)
            throw new RestaurantDraftException("В запросе отсутствует идентификатор сохранения.");
        var rules = PrepareRules(draft.BookingRules);
        var rooms = (draft.Rooms ?? []).Select(room => PrepareRoom(room)).ToArray();
        var hostesses = PrepareHostesses(draft.Hostesses ?? []);
        // A retry checks passwords against the stored Identity hashes.
        var fingerprint = draft with
        {
            Hostesses = hostesses.Length == 0 ? null
                : hostesses.Select(hostess => new HostessDraft(hostess.Email, null, hostess.FullName)).ToArray(),
        };
        var payloadHash = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(fingerprint)));

        await using var connection = await dataSource.OpenConnectionAsync(token);
        await using var transaction = await connection.BeginTransactionAsync(token);
        var store = new BookingStore(connection, transaction);
        await using (var owner = store.Command("""
            SELECT id FROM staff_users WHERE id = @id AND role = 'administrator' AND NOT is_blocked FOR SHARE
            """))
        {
            owner.Parameters.AddWithValue("id", ownerId);
            if (await owner.ExecuteScalarAsync(token) is null)
                throw new BookingRequestException(403, "Создание ресторана доступно владельцу.");
        }

        var restaurantId = await store.TryCreateRestaurantAsync(new
        {
            name = core.Name, description = core.Description, address = core.Address, phone = core.Phone,
            time_zone = core.TimeZone, creation_request_id = draft.RequestId, creation_payload_hash = payloadHash,
            owner_admin_id = ownerId,
        }, token);
        if (restaurantId is null)
        {
            await using var existing = store.Command(
                """
                SELECT id FROM public.restaurants
                WHERE creation_request_id = @request_id AND creation_payload_hash = @hash AND owner_admin_id = @owner
                """);
            existing.Parameters.AddWithValue("request_id", draft.RequestId);
            existing.Parameters.AddWithValue("hash", payloadHash);
            existing.Parameters.AddWithValue("owner", ownerId);
            var existingId = (int)(await existing.ExecuteScalarAsync(token)
                ?? throw new RestaurantDraftConflictException());
            if (hostesses.Length > 0)
                await VerifyHostessRetryAsync(store, existingId, hostesses, token);
            return existingId;
        }

        await SaveHoursAsync(store, restaurantId.Value, draft, token);

        rules["restaurant_id"] = restaurantId.Value;
        await store.CreateAsync(BookingTable.BookingRules, rules, token);

        foreach (var hostess in hostesses)
            await CreateHostessAsync(store, restaurantId.Value, hostess, token);

        var savedRooms = new List<(int Id, RoomToSave Room)>();
        var savedTables = new List<(int Id, JsonObject Geometry)>();
        foreach (var room in rooms)
        {
            var roomId = await store.CreateAsync(BookingTable.Rooms,
                new { restaurant_id = restaurantId, name = room.Name, floor_plan = room.Plan }, token);
            savedRooms.Add((roomId, room));

            foreach (var table in room.Tables)
            {
                var tableId = await store.CreateAsync(BookingTable.Tables, new
                {
                    room_id = roomId, table_number = table.Number.ToString(CultureInfo.InvariantCulture),
                    max_guests = table.MaxGuests,
                }, token);
                savedTables.Add((tableId, table.Geometry));
            }
        }

        foreach (var (id, geometry) in savedTables)
            geometry["table_id"] = id;

        foreach (var (id, room) in savedRooms)
            await store.UpdateAsync(BookingTable.Rooms, id, new { floor_plan = room.Plan }, token);

        await transaction.CommitAsync(token);
        return restaurantId.Value;
    }

    private static Task<int> CreateHostessAsync(BookingStore store, int restaurantId, HostessToSave hostess,
        CancellationToken token) => store.CreateAsync(BookingTable.StaffUsers, new
    {
        restaurant_id = restaurantId,
        full_name = hostess.FullName ?? hostess.Email[..hostess.Email.IndexOf('@')],
        email = hostess.Email,
        password_hash = AccountStore.HashPassword(hostess.Password!),
        role = "hostess",
    }, token);

    private static HostessToSave[] PrepareHostesses(HostessDraft[] drafts, bool editing = false)
    {
        var hostesses = new List<HostessToSave>(drafts.Length);
        var emails = new HashSet<string>(StringComparer.Ordinal);
        foreach (var hostess in drafts)
        {
            var email = hostess?.Email?.Trim().ToLowerInvariant();
            if (email is not { Length: <= 254 } || !MailAddress.TryCreate(email, out var address)
                || address.Address != email || email.Contains('\0'))
                throw new RestaurantDraftException("Укажите действительный e-mail для входа хостеса.");
            if (!emails.Add(email))
                throw new RestaurantDraftException("Для каждого хостеса укажите отдельный e-mail.");
            var id = hostess?.Id;
            if (id is not null && (!editing || id <= 0))
                throw new RestaurantDraftException("Некорректный идентификатор хостеса.");
            var password = hostess?.Password;
            if ((id is null || password is not null)
                && (password is not { Length: >= 8 and <= 1024 } || string.IsNullOrWhiteSpace(password)))
                throw new RestaurantDraftException("Пароль хостеса должен содержать от 8 до 1024 символов.");

            var fullName = hostess?.FullName?.Trim();
            if (fullName is not null && (fullName.Length is 0 or > 150 || fullName.Contains('\0')))
                throw new RestaurantDraftException("Укажите ФИО хостеса длиной до 150 символов.");
            if (editing && fullName is null)
                throw new RestaurantDraftException("Укажите ФИО хостеса.");
            hostesses.Add(new(email, password, fullName, id));
        }
        return hostesses.ToArray();
    }

    private static async Task VerifyHostessRetryAsync(BookingStore store, int restaurantId,
        HostessToSave[] hostesses, CancellationToken token)
    {
        var passwords = hostesses.ToDictionary(hostess => hostess.Email, hostess => hostess.Password, StringComparer.Ordinal);
        await using var command = store.Command("""
            SELECT email, password_hash FROM staff_users
            WHERE restaurant_id = @restaurant AND role = 'hostess' AND email = ANY(@emails)
            """);
        command.Parameters.AddWithValue("restaurant", restaurantId);
        command.Parameters.AddWithValue("emails", passwords.Keys.ToArray());
        await using var reader = await command.ExecuteReaderAsync(token);
        while (await reader.ReadAsync(token))
        {
            if (!passwords.Remove(reader.GetString(0), out var password) || !AccountStore.VerifyPassword(reader.GetString(1), password!))
                throw new RestaurantDraftConflictException();
        }
        if (passwords.Count > 0)
            throw new RestaurantDraftConflictException();
    }

    private static RoomToSave PrepareRoom(RoomDraft? room, bool editing = false)
    {
        if (room is null || room.Plan.ValueKind != JsonValueKind.Object
            || JsonNode.Parse(room.Plan.GetRawText()) is not JsonObject plan
            || plan["walls"] is not JsonArray
            || plan["openings"] is not JsonArray || plan["tables"] is not JsonArray tables)
            throw new RestaurantDraftException("У каждого зала должна быть сохранённая схема с замкнутым контуром.");

        if (room.DbId is not null && (!editing || room.DbId <= 0))
            throw new RestaurantDraftException("Некорректный идентификатор зала.");
        if (plan["outline"] is not JsonObject outline || outline["points"] is not JsonArray { Count: >= 3 }
            || outline["bends"] is not JsonArray)
        {
            if (editing && room.DbId is not null && plan["outline"] is null && tables.Count == 0
                && ((JsonArray)plan["walls"]!).Count == 0 && ((JsonArray)plan["openings"]!).Count == 0)
                return new(Required(room.Name, "название зала", 50), plan, [], room.DbId);
            throw new RestaurantDraftException("У каждого зала должна быть сохранённая схема с замкнутым контуром.");
        }
        var numbers = new HashSet<int>();
        var prepared = new List<TableToSave>();
        foreach (var node in tables)
        {
            if (node is not JsonObject table || !TryInteger(table, "number", out var number)
                || number < 1 || !numbers.Add(number))
                throw new RestaurantDraftException("Номера столов в одном зале должны быть уникальными.");

            int? id = null;
            if (!table.ContainsKey("table_id"))
                throw new RestaurantDraftException($"У нового стола №{number} поле table_id должно быть пустым.");
            if (table["table_id"] is not null)
            {
                if (!editing || room.DbId is null || !TryInteger(table, "table_id", out var tableId) || tableId <= 0)
                    throw new RestaurantDraftException($"Некорректный идентификатор стола №{number}.");
                id = tableId;
            }

            if (!TryInteger(table, "chairs", out var chairs) || !TryInteger(table, "sofa", out var sofa)
                || chairs is < 0 or > 20 || sofa is < 0 or > 20 || chairs + sofa is < 1 or > 20)
                throw new RestaurantDraftException($"Для стола №{number} укажите от 1 до 20 мест.");

            prepared.Add(new(table, number, chairs + sofa, id));
        }

        return new(Required(room.Name, "название зала", 50), plan, prepared.ToArray(), room.DbId);
    }

    private static bool TryInteger(JsonObject item, string key, out int value)
    {
        value = 0;
        return item[key] is JsonValue node && node.TryGetValue(out value);
    }

    private static Dictionary<string, object> PrepareRules(RulesDraft? rules)
    {
        if (rules is not { MinDurationMinutes: > 0 and var minimum, MaxDurationMinutes: > 0 and var maximum }
            || maximum < minimum)
            throw new RestaurantDraftException("Укажите минимальную и максимальную длительность брони. Максимум должен быть не меньше минимума.");

        var values = new Dictionary<string, object>
        {
            ["auto_confirm"] = rules.AutoConfirm,
            ["min_duration_minutes"] = minimum,
            ["max_duration_minutes"] = maximum,
        };
        Add("slot_minutes", rules.SlotMinutes, 1);
        Add("buffer_minutes", rules.BufferMinutes, 0);
        Add("lead_time_minutes", rules.LeadTimeMinutes, 0);
        Add("late_wait_minutes", rules.LateWaitMinutes, 0);
        return values;

        void Add(string field, int? value, int min)
        {
            if (value is null) return;
            if (value < min) throw new RestaurantDraftException("Проверьте значения правил бронирования.");
            values[field] = value.Value;
        }
    }

    private static (TimeOnly? OpensAt, TimeOnly? ClosesAt) ParseHours(string? opens, string? closes, bool closed)
    {
        if (closed) return (null, null);
        if (!TimeOnly.TryParseExact(opens, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var open)
            || !TimeOnly.TryParseExact(closes, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var close)
            || open == close)
            throw new RestaurantDraftException("Проверьте время открытия и закрытия для рабочих дней.");
        return (open, close);
    }

    private static string Required(string? value, string field, int maxLength = int.MaxValue)
    {
        var trimmed = NullIfBlank(value);
        if (trimmed is null || trimmed.Length > maxLength)
            throw new RestaurantDraftException($"Проверьте поле «{field}».");
        return trimmed;
    }

    private static string? NullIfBlank(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
