using System.Security.Cryptography;
using Microsoft.AspNetCore.Identity;
using Npgsql;

namespace Booking.Api.Database;

internal sealed class AccountStore(NpgsqlDataSource database)
{
    public static readonly TimeSpan SessionLifetime = TimeSpan.FromHours(12);
    private static readonly PasswordHasher<string> Hasher = new();
    private static readonly string PlaceholderHash = Hasher.HashPassword("", Convert.ToHexString(RandomNumberGenerator.GetBytes(32)));

    public async Task<AccountSession?> RegisterGuestAsync(string name, string phone, string? email, string password,
        CancellationToken token)
    {
        var hash = HashPassword(password);
        await using var connection = await database.OpenConnectionAsync(token);
        await using var transaction = await connection.BeginTransactionAsync(token);
        var store = new BookingStore(connection, transaction);
        if (email is not null)
        {
            // Serialize sign-ups for the same email without changing older guest records.
            await using var lockEmail = store.Command("SELECT pg_advisory_xact_lock(hashtextextended(@email, 9815))");
            lockEmail.Parameters.AddWithValue("email", email);
            await lockEmail.ExecuteNonQueryAsync(token);
        }

        await using var command = store.Command("""
            INSERT INTO guests (name, phone, email, password_hash, consent_at)
            SELECT @name, @phone, @email, @hash, now()
            WHERE NOT EXISTS (SELECT 1 FROM guests WHERE lower(btrim(email)) = @email)
            ON CONFLICT (phone) DO NOTHING
            RETURNING id
            """);
        command.Parameters.AddWithValue("name", name);
        command.Parameters.AddWithValue("phone", phone);
        command.Parameters.Add(new NpgsqlParameter<string?>("email", NpgsqlTypes.NpgsqlDbType.Text) { TypedValue = email });
        command.Parameters.AddWithValue("hash", hash);
        if (await command.ExecuteScalarAsync(token) is not int guestId)
            return null;

        var session = await CreateSessionAsync(store, guestId, null, DateTime.UtcNow, token);
        await transaction.CommitAsync(token);
        return session;
    }

    public async Task<LoginResult> SignInAsync(string login, string password, CancellationToken token)
    {
        await using var connection = await database.OpenConnectionAsync(token);
        await using var transaction = await connection.BeginTransactionAsync(token);

        await using (var command = new NpgsqlCommand("SELECT pg_advisory_xact_lock(hashtextextended(@login, 9814))",
            connection, transaction))
        {
            command.Parameters.AddWithValue("login", login);
            await command.ExecuteNonQueryAsync(token);
        }

        var now = DateTime.UtcNow;
        await using (var command = new NpgsqlCommand(
            "SELECT locked_until FROM login_attempts WHERE login_key = sha256(convert_to(@login, 'UTF8'))",
            connection, transaction))
        {
            command.Parameters.AddWithValue("login", login);
            if (await command.ExecuteScalarAsync(token) is DateTime lockedUntil && lockedUntil > now)
                return new(null, null, lockedUntil - now);
        }

        int? guestId = null;
        int? staffId = null;
        AccountProfile? profile = null;
        var canSignIn = false;
        var foundAccount = false;
        var matchingPasswords = 0;

        var lookup = login.Contains('@')
            ? """
                SELECT id, NULL::integer, password_hash, 'guest', true, name, email
                FROM guests WHERE lower(btrim(email)) = @login
                UNION ALL
                SELECT NULL::integer, id, password_hash, role::text, NOT is_blocked, full_name, email
                FROM staff_users WHERE lower(email) = @login
                """
            : """
                SELECT id, NULL::integer, password_hash, 'guest', true, name, email
                FROM guests WHERE phone = @login
                """;
        await using (var command = new NpgsqlCommand(lookup, connection, transaction))
        {
            command.Parameters.AddWithValue("login", login);
            await using var reader = await command.ExecuteReaderAsync(token);
            while (await reader.ReadAsync(token))
            {
                foundAccount = true;
                if (!VerifyPassword(reader.GetString(2), password))
                    continue;

                matchingPasswords++;
                guestId = reader.IsDBNull(0) ? null : reader.GetInt32(0);
                staffId = reader.IsDBNull(1) ? null : reader.GetInt32(1);
                profile = new(reader.GetString(3), reader.GetString(5), ReadEmail(reader, 6));
                canSignIn = reader.GetBoolean(4);
            }
        }

        if (!foundAccount)
            VerifyPassword(PlaceholderHash, password);

        if (!canSignIn || matchingPasswords != 1)
        {
            await using var command = new NpgsqlCommand("""
                INSERT INTO login_attempts (login_key, failed_count, last_failed_at)
                VALUES (sha256(convert_to(@login, 'UTF8')), 1, @now)
                ON CONFLICT (login_key) DO UPDATE SET
                    failed_count = CASE WHEN login_attempts.last_failed_at <= @now - interval '15 minutes'
                        THEN 1 ELSE login_attempts.failed_count + 1 END,
                    last_failed_at = @now,
                    locked_until = CASE WHEN login_attempts.last_failed_at > @now - interval '15 minutes'
                        AND login_attempts.failed_count >= 4 THEN @now + interval '15 minutes' END
                RETURNING locked_until
                """, connection, transaction);
            command.Parameters.AddWithValue("login", login);
            command.Parameters.AddWithValue("now", now);
            var lockedUntil = await command.ExecuteScalarAsync(token);
            await transaction.CommitAsync(token);
            return new(null, null, lockedUntil is DateTime until ? until - now : null);
        }

        var store = new BookingStore(connection, transaction);
        await using (var command = store.Command(
            "DELETE FROM login_attempts WHERE login_key = sha256(convert_to(@login, 'UTF8'))"))
        {
            command.Parameters.AddWithValue("login", login);
            await command.ExecuteNonQueryAsync(token);
        }
        var session = await CreateSessionAsync(store, guestId, staffId, now, token);
        await transaction.CommitAsync(token);
        return new(session, profile, null);
    }

    private static async Task<AccountSession> CreateSessionAsync(BookingStore store, int? guestId, int? staffId,
        DateTime now, CancellationToken token)
    {
        var session = new AccountSession(Guid.NewGuid(), now.Add(SessionLifetime));
        await using var command = store.Command("""
            INSERT INTO auth_sessions (id, guest_id, staff_user_id, expires_at)
            VALUES (@id, @guest, @staff, @expires)
            """);
        command.Parameters.AddWithValue("id", session.Id);
        command.Parameters.Add(new NpgsqlParameter<int?>("guest", guestId));
        command.Parameters.Add(new NpgsqlParameter<int?>("staff", staffId));
        command.Parameters.AddWithValue("expires", session.ExpiresAt);
        await command.ExecuteNonQueryAsync(token);
        return session;
    }

    public async Task<SessionAccount?> FindSessionAsync(Guid id, CancellationToken token)
    {
        await using var command = database.CreateCommand("""
            SELECT coalesce(session.staff_user_id, session.guest_id),
                CASE WHEN session.guest_id IS NOT NULL THEN 'guest' ELSE staff.role::text END,
                staff.restaurant_id, coalesce(guest.name, staff.full_name), coalesce(guest.email, staff.email)
            FROM auth_sessions session
            LEFT JOIN staff_users staff ON staff.id = session.staff_user_id
            LEFT JOIN guests guest ON guest.id = session.guest_id
            WHERE session.id = @id AND session.expires_at > now()
                AND (session.guest_id IS NOT NULL OR NOT staff.is_blocked)
            """);
        command.Parameters.AddWithValue("id", id);
        await using var reader = await command.ExecuteReaderAsync(token);
        return await reader.ReadAsync(token)
            ? new(reader.GetInt32(0), reader.IsDBNull(2) ? null : reader.GetInt32(2),
                new(reader.GetString(1), reader.GetString(3), ReadEmail(reader, 4)))
            : null;
    }

    public async Task SignOutAsync(Guid id, CancellationToken token)
    {
        await using var command = database.CreateCommand("DELETE FROM auth_sessions WHERE id = @id");
        command.Parameters.AddWithValue("id", id);
        await command.ExecuteNonQueryAsync(token);
    }

    public async Task<AccountDetails?> ReadAccountAsync(int id, bool isGuest, CancellationToken token)
    {
        if (!isGuest)
        {
            AccountDetails account;
            await using (var command = database.CreateCommand("""
                SELECT s.full_name, s.email, s.role::text, r.name
                FROM staff_users s LEFT JOIN restaurants r ON r.id = s.restaurant_id
                WHERE s.id = @id AND NOT s.is_blocked
                """))
            {
                command.Parameters.AddWithValue("id", id);
                await using var reader = await command.ExecuteReaderAsync(token);
                if (!await reader.ReadAsync(token)) return null;
                account = new(reader.GetString(0), ReadEmail(reader, 1), reader.GetString(2), null, null,
                    reader.IsDBNull(3) ? null : reader.GetString(3), [], [], []);
            }
            return account.Role == "administrator"
                ? account with { Restaurants = await ReadOwnedRestaurantsAsync(database, id, null, token) }
                : account;
        }

        await using var connection = await database.OpenConnectionAsync(token);
        await using var guest = new NpgsqlCommand("""
            SELECT name, email, phone, consent_at FROM guests WHERE id = @id;
            SELECT b.booking_number, r.id, r.name, rm.name, t.table_number, b.starts_at, b.ends_at, r.time_zone,
                b.guest_count, b.wishes, b.status::text, b.id,
                b.status IN ('pending', 'confirmed', 'arrived') AND b.ends_at > statement_timestamp() AS active,
                b.status IN ('pending', 'confirmed') AND b.starts_at > statement_timestamp() AS can_cancel
            FROM bookings b
            JOIN tables t ON t.id = b.table_id
            JOIN rooms rm ON rm.id = t.room_id
            JOIN restaurants r ON r.id = rm.restaurant_id
            WHERE b.guest_id = @id
            ORDER BY b.starts_at, b.id;
            """, connection);
        guest.Parameters.AddWithValue("id", id);
        await using var results = await guest.ExecuteReaderAsync(token);
        if (!await results.ReadAsync(token))
            return null;

        var name = results.GetString(0);
        var email = ReadEmail(results, 1);
        var phone = results.GetString(2);
        var consentAt = results.GetDateTime(3);
        await results.NextResultAsync(token);
        var bookings = new List<AccountBooking>();
        var history = new List<AccountBooking>();
        while (await results.ReadAsync(token))
        {
            var list = results.GetBoolean(12) ? bookings : history;
            list.Add(new(results.GetString(0), results.GetInt32(1), results.GetString(2), results.GetString(3),
                results.GetString(4), results.GetDateTime(5), results.GetDateTime(6), results.GetString(7),
                results.GetInt16(8), results.IsDBNull(9) ? null : results.GetString(9), results.GetString(10),
                results.GetInt32(11), results.GetBoolean(13)));
        }
        history.Reverse();
        return new(name, email, "guest", phone, consentAt, null, bookings, history, []);
    }

    internal static async Task<List<OwnedRestaurant>> ReadOwnedRestaurantsAsync(
        NpgsqlDataSource database, int ownerId, int? restaurantId, CancellationToken token)
    {
        await using var command = database.CreateCommand("""
            SELECT r.id, r.name, r.time_zone FROM restaurants r
            JOIN staff_users s ON s.id = r.owner_admin_id
            WHERE s.id = @owner AND s.role = 'administrator' AND NOT s.is_blocked
                AND (@restaurant IS NULL OR r.id = @restaurant)
            ORDER BY r.name, r.id
            """);
        command.Parameters.AddWithValue("owner", ownerId);
        command.Parameters.AddWithValue("restaurant", NpgsqlTypes.NpgsqlDbType.Integer, (object?)restaurantId ?? DBNull.Value);
        var restaurants = new List<OwnedRestaurant>();
        await using var reader = await command.ExecuteReaderAsync(token);
        while (await reader.ReadAsync(token))
            restaurants.Add(new(reader.GetInt32(0), reader.GetString(1), reader.GetString(2)));
        return restaurants;
    }

    public async Task<GuestCancellation> CancelBookingAsync(int guestId, int bookingId, CancellationToken token)
    {
        await using var connection = await database.OpenConnectionAsync(token);
        await using var transaction = await connection.BeginTransactionAsync(token);
        var store = new BookingStore(connection, transaction);
        await using var booking = store.Command("""
            SELECT status::text FROM bookings WHERE id = @booking AND guest_id = @guest FOR UPDATE
            """);
        booking.Parameters.AddWithValue("booking", bookingId);
        booking.Parameters.AddWithValue("guest", guestId);
        var status = (string?)await booking.ExecuteScalarAsync(token);
        if (status is null) return GuestCancellation.NotFound;
        if (status == "cancelled_by_guest") return GuestCancellation.Cancelled;
        if (status is not ("pending" or "confirmed")) return GuestCancellation.Unavailable;

        await using var cancel = store.Command("""
            WITH cancelled AS (
                UPDATE bookings SET status = 'cancelled_by_guest',
                    cancellation_reason = NULL, updated_at = clock_timestamp()
                WHERE id = @booking AND guest_id = @guest AND starts_at > clock_timestamp()
                RETURNING id
            )
            INSERT INTO audit_log (guest_id, object_type, object_id, action)
            SELECT @guest, 'booking', id, 'cancelled' FROM cancelled
            """);
        cancel.Parameters.AddWithValue("booking", bookingId);
        cancel.Parameters.AddWithValue("guest", guestId);
        if (await cancel.ExecuteNonQueryAsync(token) == 0) return GuestCancellation.Unavailable;
        await transaction.CommitAsync(token);
        return GuestCancellation.Cancelled;
    }

    private static string? ReadEmail(NpgsqlDataReader reader, int column)
    {
        var email = reader.IsDBNull(column) ? null : reader.GetString(column).Trim();
        return string.IsNullOrEmpty(email) ? null : email;
    }

    internal static string HashPassword(string password) => Hasher.HashPassword("", password);

    internal static bool VerifyPassword(string hash, string password)
    {
        try
        {
            return Hasher.VerifyHashedPassword("", hash, password) != PasswordVerificationResult.Failed;
        }
        catch (FormatException)
        {
            return false;
        }
    }
}

internal sealed record AccountSession(Guid Id, DateTime ExpiresAt);
internal sealed record AccountProfile(string Role, string Name, string? Email);
internal sealed record AccountDetails(string Name, string? Email, string Role, string? Phone, DateTime? ConsentAt,
    string? Restaurant, IReadOnlyList<AccountBooking> Bookings, IReadOnlyList<AccountBooking> History,
    IReadOnlyList<OwnedRestaurant> Restaurants);
internal sealed record OwnedRestaurant(int Id, string Name, string TimeZone);
internal sealed record AccountBooking(string Number, int RestaurantId, string Restaurant, string Room, string TableNumber,
    DateTime StartsAt, DateTime EndsAt, string TimeZone, int GuestCount, string? Comment, string Status, int Id, bool CanCancel);
internal enum GuestCancellation { Cancelled, NotFound, Unavailable }
internal sealed record SessionAccount(int Id, int? RestaurantId, AccountProfile Profile);
internal sealed record LoginResult(AccountSession? Session, AccountProfile? Profile, TimeSpan? RetryAfter);
