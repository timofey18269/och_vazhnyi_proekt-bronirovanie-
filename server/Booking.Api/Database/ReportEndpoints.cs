using System.Security.Claims;
using Npgsql;

namespace Booking.Api.Database;

internal static class ReportEndpoints
{
    public static void MapReportEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/reports");
        group.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            http.Response.Headers.CacheControl = "no-store";
            if (http.User.Identity?.IsAuthenticated != true) return Results.Unauthorized();
            if (!http.User.IsInRole("administrator")
                || !int.TryParse(http.User.FindFirstValue(ClaimTypes.NameIdentifier), out _))
                return Results.StatusCode(403);
            try
            {
                return await next(context);
            }
            catch (BookingRequestException error)
            {
                return Results.Problem(detail: error.Message, statusCode: error.StatusCode);
            }
            catch (NpgsqlException error)
            {
                http.RequestServices.GetRequiredService<ILogger<ReportStore>>()
                    .LogError("Reports failed. PostgreSQL SQLSTATE: {SqlState}", error.SqlState);
                return Results.Problem(detail: "Не удалось получить данные для отчёта.", statusCode: 503);
            }
        });
        group.MapGet("/restaurants", RestaurantsAsync);
        group.MapGet("/{report}", DownloadAsync);
    }

    private static async Task<IResult> RestaurantsAsync(HttpContext context, CancellationToken token)
    {
        var database = context.RequestServices.GetService<NpgsqlDataSource>();
        if (database is null) return Results.StatusCode(503);
        var restaurants = await AccountStore.ReadOwnedRestaurantsAsync(database, OwnerId(context), null, token);
        return Results.Ok(new { restaurants = restaurants.Select(restaurant =>
        {
            var zone = GuestBookingStore.ResolveTimeZone(restaurant.TimeZone);
            var today = GuestBookingStore.DateRange(zone, 0).Today;
            return new { restaurant.Id, restaurant.Name, from = today.AddDays(-6), to = today };
        }) });
    }

    private static async Task<IResult> DownloadAsync(string report, int restaurantId, DateOnly from, DateOnly to,
        HttpContext context, CancellationToken token)
    {
        if (report is not ("hourly" or "weekdays" or "popular" or "cancellations" or "bookings"))
            return Results.NotFound();
        if (from <= DateOnly.MinValue.AddDays(1) || to >= DateOnly.MaxValue.AddDays(-1) || from > to)
            return Results.Problem(detail: "Проверьте даты начала и окончания периода.", statusCode: 400);

        var store = context.RequestServices.GetService<ReportStore>();
        var database = context.RequestServices.GetService<NpgsqlDataSource>();
        if (store is null || database is null) return Results.StatusCode(503);
        var owned = await AccountStore.ReadOwnedRestaurantsAsync(database, OwnerId(context), restaurantId, token);
        if (owned.Count == 0) return Results.StatusCode(403);
        var restaurant = new ReportRestaurant(owned[0].Id, owned[0].Name,
            GuestBookingStore.ResolveTimeZone(owned[0].TimeZone));

        var sheet = await store.BuildAsync(restaurant, report, from, to, token);
        return Results.File(ReportWorkbook.Write(sheet),
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            $"{report}-{restaurantId}-{from:yyyy-MM-dd}-{to:yyyy-MM-dd}.xlsx");
    }

    private static int OwnerId(HttpContext context) =>
        int.Parse(context.User.FindFirstValue(ClaimTypes.NameIdentifier)!, System.Globalization.CultureInfo.InvariantCulture);
}
