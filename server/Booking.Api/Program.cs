var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();

app.UseDefaultFiles();
app.UseStaticFiles();

app.MapGet("/api/health", () => new { status = "ok" });
app.MapFallbackToFile("/add_room", "index.html");
app.MapFallbackToFile("/add_restaurant", "index.html");

app.Run();
