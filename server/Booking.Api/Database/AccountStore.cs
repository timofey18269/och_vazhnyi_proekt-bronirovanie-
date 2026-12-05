using System.Security.Cryptography;
using Microsoft.AspNetCore.Identity;
using Npgsql;

namespace Booking.Api.Database;

internal sealed class AccountStore(NpgsqlDataSource database)
{
    public static readonly TimeSpan SessionLifetime = TimeSpan.FromHours(12);
    private static readonly PasswordHasher<string> Hasher = new();
    private static readonly string PlaceholderHash = Hasher.HashPassword("", Convert.ToHexString(RandomNumberGenerator.GetBytes(32)));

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

        var session = new AccountSession(Guid.NewGuid(), now.Add(SessionLifetime));
        await using (var command = new NpgsqlCommand("""
            DELETE FROM login_attempts WHERE login_key = sha256(convert_to(@login, 'UTF8'));
            INSERT INTO auth_sessions (id, guest_id, staff_user_id, expires_at)
            VALUES (@id, @guest, @staff, @expires);
            """, connection, transaction))
        {
            command.Parameters.AddWithValue("login", login);
            command.Parameters.AddWithValue("id", session.Id);
            command.Parameters.Add(new NpgsqlParameter<int?>("guest", guestId));
            command.Parameters.Add(new NpgsqlParameter<int?>("staff", staffId));
            command.Parameters.AddWithValue("expires", session.ExpiresAt);
            await command.ExecuteNonQueryAsync(token);
        }
        await transaction.CommitAsync(token);
        return new(session, profile, null);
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
            await using var command = database.CreateCommand("""
                SELECT s.full_name, s.email, s.role::text, r.name
                FROM staff_users s JOIN restaurants r ON r.id = s.restaurant_id
                WHERE s.id = @id AND NOT s.is_blocked
                """);
            command.Parameters.AddWithValue("id", id);
            await using var reader = await command.ExecuteReaderAsync(token);
            return await reader.ReadAsync(token)
                ? new(reader.GetString(0), ReadEmail(reader, 1), reader.GetString(2), null, null, reader.GetString(3), [])
                : null;
        }

        await using var connection = await database.OpenConnectionAsync(token);
        await using var guest = new NpgsqlCommand("""
            SELECT name, email, phone, consent_at FROM guests WHERE id = @id;
            SELECT b.booking_number, r.id, r.name, rm.name, t.table_number, b.starts_at, b.ends_at, r.time_zone,
                b.guest_count, b.wishes, b.status::text
            FROM bookings b
            JOIN tables t ON t.id = b.table_id
            JOIN rooms rm ON rm.id = t.room_id
            JOIN restaurants r ON r.id = rm.restaurant_id
            WHERE b.guest_id = @id AND b.status IN ('pending', 'confirmed', 'arrived')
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
        while (await results.ReadAsync(token))
        {
            bookings.Add(new(results.GetString(0), results.GetInt32(1), results.GetString(2), results.GetString(3),
                results.GetString(4), results.GetDateTime(5), results.GetDateTime(6), results.GetString(7),
                results.GetInt16(8), results.IsDBNull(9) ? null : results.GetString(9), results.GetString(10)));
        }
        return new(name, email, "guest", phone, consentAt, null, bookings);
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
    string? Restaurant, IReadOnlyList<AccountBooking> Bookings);
internal sealed record AccountBooking(string Number, int RestaurantId, string Restaurant, string Room, string TableNumber,
    DateTime StartsAt, DateTime EndsAt, string TimeZone, int GuestCount, string? Comment, string Status);
internal sealed record SessionAccount(int Id, int? RestaurantId, AccountProfile Profile);
internal sealed record LoginResult(AccountSession? Session, AccountProfile? Profile, TimeSpan? RetryAfter);
