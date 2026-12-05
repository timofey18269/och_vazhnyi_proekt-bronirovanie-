using Booking.Api.Database;
using Npgsql;

var builder = WebApplication.CreateBuilder(args);
if (builder.Configuration.GetConnectionString("Booking") is { Length: > 0 } connectionString)
{
    builder.Services.AddSingleton(_ => NpgsqlDataSource.Create(connectionString));
    builder.Services.AddSingleton<RestaurantWriter>();
    builder.Services.AddSingleton<AccountStore>();
    builder.Services.AddSingleton<GuestBookingStore>();
    builder.Services.AddSingleton<HostessStore>();
}
builder.AddBookingAuthentication();
var app = builder.Build();

if (app.Services.GetService<Microsoft.IdentityModel.Tokens.SigningCredentials>() is not null)
    app.UseAuthentication();

app.Use(async (context, next) =>
{
    var path = context.Request.Path;
    if (context.User.IsInRole("hostess"))
    {
        if (path.StartsWithSegments("/api/restaurants"))
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
        var page = path.Value?.TrimEnd('/');
        if ((HttpMethods.IsGet(context.Request.Method) || HttpMethods.IsHead(context.Request.Method))
            && !path.StartsWithSegments("/api") && !path.StartsWithSegments("/assets")
            && !string.Equals(page, "/hostess", StringComparison.OrdinalIgnoreCase)
            && !string.Equals(page, "/account", StringComparison.OrdinalIgnoreCase))
        {
            context.Response.Headers.CacheControl = "no-store";
            context.Response.Redirect("/hostess");
            return;
        }
    }
    await next(context);
});

app.UseDefaultFiles();
app.UseStaticFiles();
app.MapGet("/api/health", () => new HealthResponse("ok"));
app.MapAccountEndpoints();
app.MapRestaurantEndpoints();
app.MapRestaurantVisitEndpoints();
app.MapHostessEndpoints();
app.MapFallbackToFile("/add_room", "index.html");
app.MapFallbackToFile("/add_restaurant", "index.html");
app.MapFallbackToFile("/account", "index.html");
app.MapFallbackToFile("/hostess", "index.html");
app.MapFallbackToFile("/restaurants/{restaurantId:int}", "index.html");

app.Run();

internal sealed record HealthResponse(string Status);
