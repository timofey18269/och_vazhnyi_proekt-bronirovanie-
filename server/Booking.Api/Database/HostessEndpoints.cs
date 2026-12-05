using System.Security.Claims;
using Npgsql;

namespace Booking.Api.Database;

internal static class HostessEndpoints
{
    public static void MapHostessEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/hostess");
        group.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            http.Response.Headers.CacheControl = "no-store";
            if (http.User.Identity?.IsAuthenticated != true)
                return Results.Unauthorized();
            if (!http.User.IsInRole("hostess") || !int.TryParse(http.User.FindFirstValue("restaurant_id"), out _))
                return Results.StatusCode(403);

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
                return Results.Problem(detail: "Это время уже занято. Выберите другое время.", statusCode: 409);
            }
            catch (NpgsqlException error)
            {
                var logger = http.RequestServices.GetRequiredService<ILogger<HostessStore>>();
                logger.LogError("Hostess API failed. PostgreSQL SQLSTATE: {SqlState}", error.SqlState);
                return Results.Problem(detail: "Данные временно недоступны. Попробуйте ещё раз.", statusCode: 503);
            }
        });
        group.MapGet("", ReadAsync);
        group.MapPatch("/bookings/{bookingId:int}", ChangeAsync);
    }

    private static async Task<IResult> ReadAsync(DateOnly? date, HttpContext context, CancellationToken token)
    {
        var store = context.RequestServices.GetService<HostessStore>();
        return store is null ? Results.StatusCode(503) : Results.Ok(await store.ReadAsync(RestaurantId(context), date, token));
    }

    private static async Task<IResult> ChangeAsync(int bookingId, HostessBookingChange request,
        HttpContext context, CancellationToken token)
    {
        if (!RestaurantEndpoints.IsSameOrigin(context.Request)
            || !int.TryParse(context.User.FindFirstValue(ClaimTypes.NameIdentifier), out var staffId))
            return Results.StatusCode(403);

        var store = context.RequestServices.GetService<HostessStore>();
        if (store is null)
            return Results.StatusCode(503);

        await store.ChangeAsync(RestaurantId(context), staffId, bookingId, request, token);
        return Results.NoContent();
    }

    private static int RestaurantId(HttpContext context) =>
        int.Parse(context.User.FindFirstValue("restaurant_id")!, System.Globalization.CultureInfo.InvariantCulture);
}
