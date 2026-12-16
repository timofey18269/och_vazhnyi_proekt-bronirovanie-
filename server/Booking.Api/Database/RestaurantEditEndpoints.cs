using System.Security.Claims;
using Npgsql;

namespace Booking.Api.Database;

internal static class RestaurantEditEndpoints
{
    public static void MapRestaurantEditEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/admin/restaurant");
        group.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            http.Response.Headers.CacheControl = "no-store";
            if (http.User.Identity?.IsAuthenticated != true)
                return Results.Unauthorized();
            if (!(http.User.IsInRole("administrator") || http.User.IsInRole("manager"))
                || !int.TryParse(http.User.FindFirstValue(ClaimTypes.NameIdentifier), out _))
                return Results.StatusCode(403);

            try
            {
                return await next(context);
            }
            catch (RestaurantDraftException error)
            {
                return Results.ValidationProblem(new Dictionary<string, string[]> { ["restaurant"] = [error.Message] });
            }
            catch (RestaurantDraftConflictException)
            {
                return Results.Problem(detail: "Ресторан уже изменился. Откройте редактор заново, чтобы загрузить актуальные данные.",
                    statusCode: 409);
            }
            catch (BookingRequestException error)
            {
                return Results.Problem(detail: error.Message, statusCode: error.StatusCode);
            }
            catch (PostgresException error) when (error.ConstraintName == "bookings_table_id_fkey")
            {
                return Results.Problem(detail: "Нельзя удалить стол или зал, если со столом связаны брони. Изменения не сохранены.",
                    statusCode: 409);
            }
            catch (PostgresException error) when (error.ConstraintName == "staff_users_email_unique_idx")
            {
                return Results.Problem(detail: "Один из логинов хостесов уже занят сотрудником.", statusCode: 409);
            }
            catch (PostgresException error) when (error.SqlState.StartsWith("23", StringComparison.Ordinal))
            {
                return Results.Problem(detail: "Изменения нарушают ограничения базы. Проверьте данные.", statusCode: 409);
            }
            catch (NpgsqlException error)
            {
                http.RequestServices.GetRequiredService<ILogger<RestaurantWriter>>()
                    .LogError("Restaurant edit failed. PostgreSQL SQLSTATE: {SqlState}", error.SqlState);
                return Results.Problem(detail: "Данные временно недоступны. Попробуйте ещё раз.", statusCode: 503);
            }
        });
        group.MapGet("", ReadAsync);
        group.MapPut("", UpdateAsync);
    }

    private static async Task<IResult> ReadAsync(int? restaurantId, HttpContext context, CancellationToken token)
    {
        var writer = context.RequestServices.GetService<RestaurantWriter>();
        if (writer is null)
            return Results.StatusCode(503);
        if (restaurantId is null && context.User.IsInRole("administrator"))
            return Results.BadRequest();
        var draft = await writer.ReadForEditAsync(StaffId(context), restaurantId, token);
        return draft is null ? Results.NotFound() : Results.Ok(draft.Value);
    }

    private static async Task<IResult> UpdateAsync(int? restaurantId, RestaurantDraft draft, HttpContext context, CancellationToken token)
    {
        if (!RestaurantEndpoints.IsSameOrigin(context.Request))
            return Results.StatusCode(403);
        var version = context.Request.Headers.IfMatch.ToString().Trim('"');
        if (string.IsNullOrEmpty(version) || (restaurantId is null && context.User.IsInRole("administrator")))
            return Results.BadRequest();

        var writer = context.RequestServices.GetService<RestaurantWriter>();
        if (writer is null)
            return Results.StatusCode(503);
        return Results.Ok(await writer.UpdateAsync(StaffId(context), restaurantId, version, draft, token));
    }

    private static int StaffId(HttpContext context) =>
        int.Parse(context.User.FindFirstValue(ClaimTypes.NameIdentifier)!, System.Globalization.CultureInfo.InvariantCulture);
}
