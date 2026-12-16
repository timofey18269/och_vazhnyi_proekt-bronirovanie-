using System.Security.Claims;
using System.Net.Mail;
using System.Text;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using Npgsql;

namespace Booking.Api.Database;

internal static class AccountEndpoints
{
    private const string CookieName = "booking.session";
    private const string TokenAudience = "booking-web";
    private const string TokenIssuer = "booking-api";
    private const string SessionClaim = "jti";
    private static readonly object SessionLookupFailed = new();

    public static void AddBookingAuthentication(this WebApplicationBuilder builder)
    {
        var secret = builder.Configuration["Authentication:SigningKey"];
        if (secret is null || Encoding.UTF8.GetByteCount(secret) < 32)
            return;

        var key = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(secret));
        builder.Services.AddSingleton(new SigningCredentials(key, SecurityAlgorithms.HmacSha256));
        builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer(options =>
        {
            options.MapInboundClaims = false;
            options.TokenValidationParameters = new()
            {
                ValidIssuer = TokenIssuer,
                ValidAudience = TokenAudience,
                IssuerSigningKey = key,
                ValidateIssuerSigningKey = true,
                ValidAlgorithms = [SecurityAlgorithms.HmacSha256],
                ClockSkew = TimeSpan.Zero,
            };
            options.Events = new()
            {
                OnMessageReceived = context =>
                {
                    if (context.Request.Cookies.TryGetValue(CookieName, out var jwt))
                        context.Token = jwt;
                    else
                        context.NoResult();
                    return Task.CompletedTask;
                },
                OnTokenValidated = ValidateSessionAsync,
            };
        });
    }

    public static void MapAccountEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/auth");
        group.AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            if (context.HttpContext.Items.ContainsKey(SessionLookupFailed))
                return Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
            try
            {
                return await next(context);
            }
            catch (NpgsqlException error)
            {
                var logger = context.HttpContext.RequestServices.GetRequiredService<ILogger<AccountStore>>();
                logger.LogError("Account service failed. PostgreSQL SQLSTATE: {SqlState}", error.SqlState);
                return Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
            }
        });
        group.MapPost("/login", LoginAsync);
        group.MapPost("/register", RegisterAsync);
        group.MapGet("/me", (HttpContext context) =>
            context.User.FindFirstValue(ClaimTypes.Role) is { } role && context.User.Identity?.Name is { } name
                ? Results.Ok(new AccountProfile(role, name, context.User.FindFirstValue(ClaimTypes.Email)))
                : Results.Unauthorized());
        group.MapGet("/account", AccountAsync);
        group.MapPost("/account/bookings/{bookingId:int}/cancel", CancelBookingAsync);
        group.MapPost("/logout", LogoutAsync);
    }

    private static async Task<IResult> AccountAsync(HttpContext context, CancellationToken token)
    {
        if (context.User.Identity?.IsAuthenticated != true
            || !int.TryParse(context.User.FindFirstValue(ClaimTypes.NameIdentifier), out var id)
            || context.User.FindFirstValue(ClaimTypes.Role) is not { } role)
            return Results.Unauthorized();

        var store = context.RequestServices.GetService<AccountStore>();
        if (store is null)
            return Results.StatusCode(StatusCodes.Status503ServiceUnavailable);

        var account = await store.ReadAccountAsync(id, role == "guest", token);
        return account is null ? Results.Unauthorized() : Results.Ok(account);
    }

    private static async Task<IResult> CancelBookingAsync(int bookingId, HttpContext context, CancellationToken token)
    {
        if (!RestaurantEndpoints.IsSameOrigin(context.Request))
            return Results.StatusCode(403);
        if (context.User.Identity?.IsAuthenticated != true)
            return Results.Unauthorized();
        if (!context.User.IsInRole("guest") || !int.TryParse(context.User.FindFirstValue(ClaimTypes.NameIdentifier), out var id))
            return Results.StatusCode(403);

        var store = context.RequestServices.GetService<AccountStore>();
        if (store is null)
            return Results.StatusCode(503);

        return await store.CancelBookingAsync(id, bookingId, token) switch
        {
            GuestCancellation.Cancelled => Results.NoContent(),
            GuestCancellation.NotFound => Results.NotFound(),
            _ => Results.Problem(detail: "Эту бронь уже нельзя отменить.", statusCode: 409),
        };
    }

    private static async Task<IResult> LoginAsync(LoginRequest request, HttpContext context, CancellationToken token)
    {
        if (!RestaurantEndpoints.IsSameOrigin(context.Request))
            return Results.StatusCode(StatusCodes.Status403Forbidden);

        var login = request.Login?.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(login) || login.Length > 254 || login.Contains('\0')
            || string.IsNullOrEmpty(request.Password) || request.Password.Length > 1024)
            return Results.BadRequest();

        var store = context.RequestServices.GetService<AccountStore>();
        var credentials = context.RequestServices.GetService<SigningCredentials>();
        if (store is null || credentials is null)
            return Results.StatusCode(StatusCodes.Status503ServiceUnavailable);

        var result = await store.SignInAsync(login, request.Password, token);
        if (result.RetryAfter is { } retryAfter)
        {
            context.Response.Headers.RetryAfter = Math.Ceiling(retryAfter.TotalSeconds)
                .ToString(System.Globalization.CultureInfo.InvariantCulture);
            return Results.StatusCode(StatusCodes.Status429TooManyRequests);
        }
        if (result.Session is not { } session || result.Profile is not { } profile)
            return Results.Unauthorized();

        if (Guid.TryParse(context.User.FindFirstValue(SessionClaim), out var previousId))
            await store.SignOutAsync(previousId, token);

        SetSessionCookie(context, credentials, session);
        return Results.Ok(profile);
    }

    private static async Task<IResult> RegisterAsync(RegisterRequest request, HttpContext context, CancellationToken token)
    {
        if (!RestaurantEndpoints.IsSameOrigin(context.Request))
            return Results.StatusCode(403);
        if (context.User.Identity?.IsAuthenticated == true)
            return Results.Problem(detail: "Вы уже вошли в аккаунт.", statusCode: 409);

        var name = request.Name?.Trim();
        var phone = request.Phone?.Trim();
        var email = request.Email?.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(email)) email = null;
        if (name is not { Length: > 0 and <= 50 } || name.Contains('\0'))
            return Results.Problem(detail: "Введите имя длиной до 50 символов.", statusCode: 400);
        if (phone is not { Length: 12 } || !phone.StartsWith("+7", StringComparison.Ordinal)
            || !phone.Skip(2).All(char.IsAsciiDigit))
            return Results.Problem(detail: "Введите телефон в формате +7XXXXXXXXXX.", statusCode: 400);
        if (email is not null && (email.Length > 254 || !MailAddress.TryCreate(email, out var address)
            || address.Address != email || email.Contains('\0')))
            return Results.Problem(detail: "Введите действительный e-mail.", statusCode: 400);
        if (request.Password is not { Length: >= 8 and <= 1024 } password || string.IsNullOrWhiteSpace(password))
            return Results.Problem(detail: "Введите пароль длиной от 8 до 1024 символов.", statusCode: 400);
        if (!request.Consent)
            return Results.Problem(detail: "Подтвердите согласие на обработку данных.", statusCode: 400);

        var store = context.RequestServices.GetService<AccountStore>();
        var credentials = context.RequestServices.GetService<SigningCredentials>();
        if (store is null || credentials is null)
            return Results.StatusCode(503);

        var session = await store.RegisterGuestAsync(name, phone, email, password, token);
        if (session is null)
            return Results.Problem(detail: "Телефон или e-mail уже используется. Войдите в аккаунт.", statusCode: 409);

        SetSessionCookie(context, credentials, session);
        return Results.Json(new AccountProfile("guest", name, email), statusCode: 201);
    }

    private static void SetSessionCookie(HttpContext context, SigningCredentials credentials, AccountSession session)
    {
        var jwt = new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Audience = TokenAudience,
            Issuer = TokenIssuer,
            SigningCredentials = credentials,
            Expires = session.ExpiresAt,
            Claims = new Dictionary<string, object> { [SessionClaim] = session.Id.ToString() },
        });
        var options = CookieOptionsFor(context);
        options.Expires = session.ExpiresAt;
        context.Response.Cookies.Append(CookieName, jwt, options);
    }

    private static async Task<IResult> LogoutAsync(HttpContext context, CancellationToken token)
    {
        if (!RestaurantEndpoints.IsSameOrigin(context.Request))
            return Results.StatusCode(StatusCodes.Status403Forbidden);

        if (Guid.TryParse(context.User.FindFirstValue(SessionClaim), out var id)
            && context.RequestServices.GetService<AccountStore>() is { } store)
            await store.SignOutAsync(id, token);

        context.Response.Cookies.Delete(CookieName, CookieOptionsFor(context));
        return Results.NoContent();
    }

    private static async Task ValidateSessionAsync(TokenValidatedContext context)
    {
        if (!Guid.TryParse(context.Principal?.FindFirstValue(SessionClaim), out var id)
            || context.HttpContext.RequestServices.GetService<AccountStore>() is not { } store)
        {
            context.Fail("Missing account session.");
            return;
        }

        SessionAccount? account;
        try
        {
            account = await store.FindSessionAsync(id, context.HttpContext.RequestAborted);
        }
        catch (NpgsqlException error)
        {
            var logger = context.HttpContext.RequestServices.GetRequiredService<ILogger<AccountStore>>();
            logger.LogError("Account session lookup failed. PostgreSQL SQLSTATE: {SqlState}", error.SqlState);
            context.HttpContext.Items[SessionLookupFailed] = true;
            context.Fail("Account session lookup failed.");
            return;
        }
        if (account is null)
        {
            context.Fail("Account session has expired or was revoked.");
            return;
        }

        List<Claim> claims =
        [
            new(SessionClaim, id.ToString()),
            new(ClaimTypes.NameIdentifier, account.Id.ToString()),
            new(ClaimTypes.Role, account.Profile.Role),
            new(ClaimTypes.Name, account.Profile.Name),
        ];
        if (account.Profile.Email is { } email)
            claims.Add(new(ClaimTypes.Email, email));
        if (account.RestaurantId is { } restaurantId)
            claims.Add(new("restaurant_id", restaurantId.ToString()));

        context.Principal = new ClaimsPrincipal(new ClaimsIdentity(claims, context.Scheme.Name));
    }

    private static CookieOptions CookieOptionsFor(HttpContext context) => new()
    {
        HttpOnly = true,
        SameSite = SameSiteMode.Lax,
        Secure = context.Request.IsHttps || !context.RequestServices.GetRequiredService<IWebHostEnvironment>().IsDevelopment(),
        Path = "/",
    };

    internal sealed record LoginRequest(string? Login, string? Password);
    internal sealed record RegisterRequest(string? Name, string? Phone, string? Email, string? Password, bool Consent);
}
