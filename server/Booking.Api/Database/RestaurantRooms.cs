using System.Text.Json;
using Npgsql;

namespace Booking.Api.Database;

internal static class RestaurantRooms
{
    public const string Query = """
        SELECT room.id, room.name, room.floor_plan::text, coalesce((
            SELECT json_agg(json_build_object('id', t.id, 'number', t.table_number, 'maxGuests', t.max_guests)
                ORDER BY t.id)
            FROM tables t WHERE t.room_id = room.id AND (@includeClosed OR t.is_active)
        ), '[]'::json)::text
        FROM rooms room WHERE room.restaurant_id = @id AND (@includeClosed OR NOT room.is_closed)
        ORDER BY room.id;
        """;

    public static async Task<List<RestaurantRoom>> ReadAsync(NpgsqlDataReader reader, CancellationToken token)
    {
        var rooms = new List<RestaurantRoom>();
        while (await reader.ReadAsync(token))
            rooms.Add(new(reader.GetInt32(0), reader.GetString(1),
                JsonSerializer.Deserialize<JsonElement>(reader.GetString(2)),
                JsonSerializer.Deserialize<JsonElement>(reader.GetString(3))));
        return rooms;
    }
}

internal sealed record RestaurantRoom(int Id, string Name, JsonElement Plan, JsonElement Tables);
