using System.Security.Claims;
using Npgsql;

namespace Booking.Api.Database;

internal static class RestaurantVisitEndpoints
{
    public static void MapRestaurantVisitEndpoints(this WebApplication app)
    {
        var visits = app.MapGroup("/api/restaurants/{restaurantId:int}");
        visits.AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            try
            {
                return await next(context);
            }
            catch (BookingRequestException error)
            {
                return Results.Problem(detail: error.Message, statusCode: error.StatusCode);
            }
            catch (PostgresException error) when (error.ConstraintName == "bookings_no_active_overlap")
            {
                return Results.Problem(detail: "Этот стол уже забронировали на выбранное время. Выберите другое время.",
                    statusCode: 409);
            }
            catch (PostgresException error) when (error.ConstraintName == "bookings_booking_number_key")
            {
                return Results.Problem(detail: "Этот запрос уже использован. Отправьте форму заново.", statusCode: 409);
            }
            catch (NpgsqlException error)
            {
                var logger = context.HttpContext.RequestServices.GetRequiredService<ILogger<GuestBookingStore>>();
                logger.LogError("Restaurant visit API failed. PostgreSQL SQLSTATE: {SqlState}", error.SqlState);
                return Results.Problem(detail: "Данные временно недоступны. Попробуйте ещё раз.", statusCode: 503);
            }
        });
        visits.MapGet("", DetailsAsync);
        visits.MapGet("/tables/{tableId:int}/slots", SlotsAsync);
        visits.MapGet("/tables/available", SearchTablesAsync);
        visits.MapPost("/bookings", BookAsync);
    }

    private static async Task<IResult> DetailsAsync(int restaurantId, HttpContext context, CancellationToken token)
    {
        var database = context.RequestServices.GetService<NpgsqlDataSource>();
        if (database is null)
            return Results.StatusCode(503);

        await using var connection = await database.OpenConnectionAsync(token);
        await using var command = new NpgsqlCommand("""
            SELECT r.name, r.description, r.time_zone, br.horizon_days
            FROM restaurants r LEFT JOIN booking_rules br ON br.restaurant_id = r.id
            WHERE r.id = @id;
            """ + "\n" + RestaurantRooms.Query, connection);
        command.Parameters.AddWithValue("id", restaurantId);
        command.Parameters.AddWithValue("includeClosed", false);
        await using var reader = await command.ExecuteReaderAsync(token);
        if (!await reader.ReadAsync(token))
            return Results.NotFound();

        var name = reader.GetString(0);
        var description = reader.IsDBNull(1) ? null : reader.GetString(1);
        var timeZone = GuestBookingStore.ResolveTimeZone(reader.GetString(2));
        var (today, lastDate) = GuestBookingStore.DateRange(timeZone, reader.IsDBNull(3) ? 0 : reader.GetInt32(3));
        await reader.NextResultAsync(token);
        var rooms = await RestaurantRooms.ReadAsync(reader, token);

        return Results.Ok(new { id = restaurantId, name, description, today, lastDate, rooms });
    }

    private static async Task<IResult> SlotsAsync(int restaurantId, int tableId, DateOnly date,
        HttpContext context, CancellationToken token)
    {
        var store = context.RequestServices.GetService<GuestBookingStore>();
        return store is null ? Results.StatusCode(503) :
            Results.Ok(await store.ListSlotsAsync(restaurantId, tableId, date, token));
    }

    private static async Task<IResult> SearchTablesAsync(int restaurantId, DateOnly date, TimeOnly from, TimeOnly to, int guests,
        HttpContext context, CancellationToken token)
    {
        var store = context.RequestServices.GetService<GuestBookingStore>();
        return store is null ? Results.StatusCode(503) :
            Results.Ok(new { tables = await store.SearchTablesAsync(restaurantId, date, from, to, guests, token) });
    }

    private static async Task<IResult> BookAsync(int restaurantId, GuestBookingRequest request,
        HttpContext context, CancellationToken token)
    {
        if (!RestaurantEndpoints.IsSameOrigin(context.Request))
            return Results.StatusCode(403);
        if (context.User.Identity?.IsAuthenticated != true)
            return Results.Unauthorized();
        if (!context.User.IsInRole("guest") || !int.TryParse(context.User.FindFirstValue(ClaimTypes.NameIdentifier), out var guestId))
            return Results.Problem(detail: "Для бронирования войдите под учётной записью гостя.", statusCode: 403);

        var store = context.RequestServices.GetService<GuestBookingStore>();
        return store is null ? Results.StatusCode(503) :
            Results.Ok(await store.BookAsync(restaurantId, guestId, request, token));
    }

}
