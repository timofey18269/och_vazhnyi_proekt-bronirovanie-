using System.Net;
using Npgsql;

namespace Booking.Api.Database;

internal static class RestaurantEndpoints
{
    public static void MapRestaurantEndpoints(this WebApplication app)
    {
        app.MapGet("/api/restaurants", FindAsync);
        app.MapPost("/api/restaurants", SaveAsync);
    }

    private static async Task<IResult> FindAsync(string? name, HttpContext context, CancellationToken token)
    {
        var query = name?.Trim() ?? "";
        if (query.Length > 200 || query.Contains('\0'))
            return Results.BadRequest();

        var database = context.RequestServices.GetService<NpgsqlDataSource>();
        if (database is null)
            return Results.StatusCode(StatusCodes.Status503ServiceUnavailable);

        try
        {
            await using var command = database.CreateCommand("""
                SELECT id, name, description, address FROM restaurants
                WHERE strpos(lower(name), lower(@name)) > 0
                ORDER BY lower(name), id
                LIMIT 101
                """);
            command.Parameters.AddWithValue("name", query);
            await using var reader = await command.ExecuteReaderAsync(token);
            var restaurants = new List<RestaurantSummary>();
            while (restaurants.Count < 100 && await reader.ReadAsync(token))
                restaurants.Add(new(reader.GetInt32(0), reader.GetString(1),
                    reader.IsDBNull(2) ? null : reader.GetString(2), reader.IsDBNull(3) ? null : reader.GetString(3)));
            return Results.Ok(new { restaurants, hasMore = await reader.ReadAsync(token) });
        }
        catch (NpgsqlException error)
        {
            var logger = context.RequestServices.GetRequiredService<ILogger<RestaurantWriter>>();
            logger.LogError("Restaurant search failed. PostgreSQL SQLSTATE: {SqlState}", error.SqlState);
            return Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
        }
    }

    private static async Task<IResult> SaveAsync(
        RestaurantDraft draft, HttpContext context, IWebHostEnvironment environment, CancellationToken token)
    {
        if (!IsSameOrigin(context.Request))
            return Results.StatusCode(StatusCodes.Status403Forbidden);

        var user = context.User;
        var isAdministrator = user.IsInRole("administrator") || user.IsInRole("manager");
        var localDevelopment = user.Identity?.IsAuthenticated != true
            && environment.IsDevelopment() && IsLocalRequest(context);
        if (!isAdministrator && !localDevelopment)
            return Results.StatusCode(user.Identity?.IsAuthenticated == true
                ? StatusCodes.Status403Forbidden : StatusCodes.Status401Unauthorized);

        var writer = context.RequestServices.GetService<RestaurantWriter>();
        if (writer is null)
            return Results.Problem("В настройках приложения отсутствует подключение к PostgreSQL.", statusCode: 503);

        try
        {
            var id = await writer.SaveAsync(draft, token);
            return Results.Json(new { id, hostessesCreated = draft.Hostesses?.Length ?? 0 },
                statusCode: StatusCodes.Status201Created);
        }
        catch (RestaurantDraftException error)
        {
            return Results.ValidationProblem(new Dictionary<string, string[]> { ["restaurant"] = [error.Message] });
        }
        catch (RestaurantDraftConflictException)
        {
            return Results.Problem("Этот черновик уже был сохранён с другими данными. Текущие изменения оставлены в черновике.",
                statusCode: 409);
        }
        catch (PostgresException error) when (error.ConstraintName == "staff_users_email_unique_idx")
        {
            return Results.Problem("Один из e-mail хостесов уже используется сотрудником. Проверьте логины.", statusCode: 409);
        }
        catch (PostgresException error) when (error.SqlState.StartsWith("23", StringComparison.Ordinal))
        {
            return Results.Problem("Данные ресторана нарушают ограничение базы. Проверьте введённые значения.",
                statusCode: 409);
        }
        catch (NpgsqlException error)
        {
            var logger = context.RequestServices.GetRequiredService<ILogger<RestaurantWriter>>();
            logger.LogError("Restaurant save failed. PostgreSQL SQLSTATE: {SqlState}", error.SqlState);
            return Results.Problem("Не удалось сохранить ресторан. Проверьте подключение к базе и состояние миграций.",
                statusCode: 503);
        }
    }

    private static bool IsLocalRequest(HttpContext context)
    {
        var remote = context.Connection.RemoteIpAddress;
        if (remote is null || !IPAddress.IsLoopback(remote.IsIPv4MappedToIPv6 ? remote.MapToIPv4() : remote))
            return false;

        var host = context.Request.Host.Host.Trim('[', ']');
        return host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
            || (IPAddress.TryParse(host, out var address) && IPAddress.IsLoopback(address));
    }

    internal static bool IsSameOrigin(HttpRequest request)
    {
        if (!request.Headers.TryGetValue("Origin", out var origin))
            return true;

        return origin.Count == 1
            && Uri.TryCreate(origin[0], UriKind.Absolute, out var source)
            && Uri.TryCreate($"{request.Scheme}://{request.Host}", UriKind.Absolute, out var target)
            && source.GetLeftPart(UriPartial.Authority).Equals(
                target.GetLeftPart(UriPartial.Authority), StringComparison.OrdinalIgnoreCase);
    }

    private sealed record RestaurantSummary(int Id, string Name, string? Description, string? Address);
}
