using System.Globalization;
using Npgsql;

namespace Booking.Api.Database;

internal sealed class ReportStore(NpgsqlDataSource database)
{
    private static readonly CultureInfo Russian = CultureInfo.GetCultureInfo("ru-RU");
    private sealed record Booking(int TableId, string Room, string Table, DateTime Start, DateTime End,
        int Guests, string Status, string Source)
    {
        public bool Visited => Status is "arrived" or "completed";
    }

    private readonly record struct Interval(DateTime Start, DateTime End)
    {
        public double Minutes => Math.Max(0, (End - Start).TotalMinutes);

        public Interval Overlap(Interval other) => new(
            Start > other.Start ? Start : other.Start, End < other.End ? End : other.End);
    }

    public async Task<ReportSheet> BuildAsync(ReportRestaurant restaurant, string report, DateOnly from, DateOnly to,
        CancellationToken token)
    {
        var period = new Interval(GuestBookingStore.BoundaryUtc(from, restaurant.Zone),
            GuestBookingStore.BoundaryUtc(to.AddDays(1), restaurant.Zone));
        await using var connection = await database.OpenConnectionAsync(token);
        var bookings = await ReadBookingsAsync(connection, restaurant.Id, period, token);
        var startsInPeriod = bookings.Where(booking => booking.Start >= period.Start).ToArray();

        return report switch
        {
            "hourly" or "weekdays" => await UtilizationAsync(connection, restaurant, report, from, to,
                startsInPeriod, bookings, token),
            "popular" => PopularTables(startsInPeriod, bookings, period),
            "cancellations" => Cancellations(startsInPeriod, from, to, restaurant.Zone),
            "bookings" => BookingList(startsInPeriod, restaurant.Zone),
            _ => throw new BookingRequestException(404, "Отчёт не найден."),
        };
    }

    private static async Task<List<Booking>> ReadBookingsAsync(NpgsqlConnection connection, int restaurantId,
        Interval period, CancellationToken token)
    {
        await using var command = new NpgsqlCommand("""
            SELECT t.id, rm.name, t.table_number, b.starts_at, b.ends_at, b.guest_count, b.status::text, b.source::text
            FROM rooms rm JOIN tables t ON t.room_id = rm.id JOIN bookings b ON b.table_id = t.id
            WHERE rm.restaurant_id = @restaurant AND b.starts_at < @end AND b.ends_at > @start
            ORDER BY b.starts_at, b.id
            """, connection);
        command.Parameters.AddWithValue("restaurant", restaurantId);
        command.Parameters.AddWithValue("start", period.Start);
        command.Parameters.AddWithValue("end", period.End);
        await using var reader = await command.ExecuteReaderAsync(token);
        var bookings = new List<Booking>();
        while (await reader.ReadAsync(token))
            bookings.Add(new(reader.GetInt32(0), reader.GetString(1), reader.GetString(2), reader.GetDateTime(3),
                reader.GetDateTime(4), reader.GetInt16(5), reader.GetString(6), reader.GetString(7)));
        return bookings;
    }

    private static ReportSheet PopularTables(Booking[] startsInPeriod, List<Booking> bookings, Interval period)
    {
        var counts = startsInPeriod.GroupBy(booking => booking.TableId).ToDictionary(group => group.Key, group => group.Count());
        var tables = bookings.Where(booking => booking.Start >= period.Start || booking.Visited)
            .GroupBy(booking => booking.TableId)
            .Select(group => new
            {
                Table = group.First(),
                Count = counts.GetValueOrDefault(group.Key),
                Minutes = Merge(group.Where(booking => booking.Visited)
                    .Select(booking => new Interval(booking.Start, booking.End).Overlap(period))).Sum(interval => interval.Minutes),
            })
            .OrderByDescending(entry => entry.Count).ThenByDescending(entry => entry.Minutes)
            .ThenBy(entry => entry.Table.Room).ThenBy(entry => entry.Table.Table)
            .Select(entry => new object[] { entry.Table.Room, entry.Table.Table, entry.Count, Math.Round(entry.Minutes, 2) });
        return new(["Зал", "Стол", "Количество броней", "Минут занятости"], tables);
    }

    private static ReportSheet Cancellations(Booking[] bookings, DateOnly from, DateOnly to, TimeZoneInfo zone)
    {
        var byDay = bookings.ToLookup(booking => LocalDate(booking.Start, zone));
        IEnumerable<object[]> Rows()
        {
            for (var date = from; date <= to; date = date.AddDays(1))
            {
                var day = byDay[date];
                var total = day.Count();
                var guests = day.Count(booking => booking.Status == "cancelled_by_guest");
                var staff = day.Count(booking => booking.Status == "cancelled_by_staff");
                var noShows = day.Count(booking => booking.Status == "no_show");
                yield return [date.ToString("dd.MM.yyyy"), total, guests, Percent(guests, total),
                    staff, Percent(staff, total), noShows, Percent(noShows, total)];
            }
        }
        return new(["Дата визита", "Всего броней", "Отмены гостем", "Доля отмен гостем, %",
            "Отмены рестораном", "Доля отмен рестораном, %", "Неявки", "Доля неявок, %"], Rows());
    }

    private static ReportSheet BookingList(Booking[] bookings, TimeZoneInfo zone) =>
        new(["Дата", "Время начала", "Дата окончания", "Время окончания", "Зал", "Стол", "Гостей", "Статус", "Источник"],
            bookings.Select(booking =>
            {
                var start = TimeZoneInfo.ConvertTimeFromUtc(booking.Start, zone);
                var end = TimeZoneInfo.ConvertTimeFromUtc(booking.End, zone);
                return new object[] { start.ToString("dd.MM.yyyy"), start.ToString("HH:mm"), end.ToString("dd.MM.yyyy"),
                    end.ToString("HH:mm"), booking.Room, booking.Table, booking.Guests, StatusLabel(booking.Status),
                    booking.Source switch { "online" => "Онлайн", "hostess" => "Хостес", "walk_in" => "Без брони", _ => booking.Source } };
            }));

    private static async Task<ReportSheet> UtilizationAsync(NpgsqlConnection connection, ReportRestaurant restaurant,
        string report, DateOnly from, DateOnly to, Booking[] startsInPeriod, List<Booking> bookings, CancellationToken token)
    {
        await using var query = new NpgsqlCommand("""
            SELECT t.id FROM rooms room JOIN tables t ON t.room_id = room.id
            WHERE room.restaurant_id = @restaurant AND NOT room.is_closed AND t.is_active;
            SELECT day::date,
                CASE WHEN e.id IS NULL THEN w.opens_at ELSE e.opens_at END,
                CASE WHEN e.id IS NULL THEN w.closes_at ELSE e.closes_at END
            FROM generate_series(CAST(@previous AS timestamp), CAST(@to AS timestamp), interval '1 day') AS day
            LEFT JOIN restaurant_schedule_exceptions e ON e.restaurant_id = @restaurant AND e.schedule_date = day::date
            LEFT JOIN restaurant_weekly_hours w ON w.restaurant_id = @restaurant AND w.day_of_week = extract(isodow FROM day)
            WHERE NOT coalesce(e.is_closed, w.is_closed, true)
            """, connection);
        query.Parameters.AddWithValue("restaurant", restaurant.Id);
        query.Parameters.AddWithValue("previous", from.AddDays(-1));
        query.Parameters.AddWithValue("to", to);
        await using var reader = await query.ExecuteReaderAsync(token);
        var activeTables = new HashSet<int>();
        while (await reader.ReadAsync(token)) activeTables.Add(reader.GetInt32(0));
        await reader.NextResultAsync(token);
        var schedule = new List<Interval>();
        var window = new Interval(from.ToDateTime(TimeOnly.MinValue), to.AddDays(1).ToDateTime(TimeOnly.MinValue));
        while (await reader.ReadAsync(token))
        {
            if (reader.IsDBNull(1) || reader.IsDBNull(2)) continue;
            var date = reader.GetFieldValue<DateOnly>(0);
            var opens = reader.GetFieldValue<TimeOnly>(1);
            var closes = reader.GetFieldValue<TimeOnly>(2);
            var endDate = closes < opens ? date.AddDays(1) : date;
            schedule.Add(new Interval(date.ToDateTime(opens), endDate.ToDateTime(closes)).Overlap(window));
        }

        var byHour = report == "hourly";
        var available = new double[byHour ? 24 : 7];
        var occupied = new double[available.Length];
        var workingHours = new List<(Interval Interval, int Bucket)>();
        foreach (var shift in Merge(schedule))
        {
            for (var start = shift.Start; start < shift.End;)
            {
                var nextHour = start.Date.AddHours(start.Hour + 1);
                var end = nextHour < shift.End ? nextHour : shift.End;
                var bucket = byHour ? start.Hour : WeekdayIndex(start.DayOfWeek);
                var utc = new Interval(GuestBookingStore.BoundaryUtc(start, restaurant.Zone),
                    GuestBookingStore.BoundaryUtc(end, restaurant.Zone));
                if (utc.Minutes > 0)
                {
                    workingHours.Add((utc, bucket));
                    available[bucket] += utc.Minutes * activeTables.Count;
                }
                start = end;
            }
        }

        foreach (var table in bookings.Where(booking => booking.Visited && activeTables.Contains(booking.TableId))
            .GroupBy(booking => booking.TableId))
        {
            var hour = 0;
            foreach (var visit in Merge(table.Select(booking => new Interval(booking.Start, booking.End))))
            {
                while (hour < workingHours.Count && workingHours[hour].Interval.End <= visit.Start) hour++;
                for (var i = hour; i < workingHours.Count && workingHours[i].Interval.Start < visit.End; i++)
                {
                    var (interval, bucket) = workingHours[i];
                    occupied[bucket] += interval.Overlap(visit).Minutes;
                }
            }
        }

        if (byHour)
            return new(["Час", "Доступное время столов, мин", "Занятое время столов, мин", "Загрузка, %"],
                Enumerable.Range(0, 24).Where(hour => workingHours.Any(entry => entry.Bucket == hour))
                    .Select(hour => new object[] { $"{hour:00}:00", Math.Round(available[hour], 2),
                        Math.Round(occupied[hour], 2), Percent(occupied[hour], available[hour]) }));

        var counts = startsInPeriod.ToLookup(booking => WeekdayIndex(LocalDate(booking.Start, restaurant.Zone).DayOfWeek));
        return new(["День недели", "Доступное время столов, мин", "Занятое время столов, мин", "Загрузка, %", "Количество броней"],
            Enumerable.Range(0, 7).Select(day => new object[] { Russian.DateTimeFormat.GetDayName((DayOfWeek)((day + 1) % 7)),
                Math.Round(available[day], 2), Math.Round(occupied[day], 2), Percent(occupied[day], available[day]), counts[day].Count() }));
    }

    private static IEnumerable<Interval> Merge(IEnumerable<Interval> intervals)
    {
        Interval? previous = null;
        foreach (var interval in intervals.Where(value => value.Minutes > 0).OrderBy(value => value.Start))
        {
            if (previous is { } current)
            {
                if (interval.Start <= current.End)
                {
                    if (interval.End > current.End) previous = new(current.Start, interval.End);
                    continue;
                }
                yield return current;
            }
            previous = interval;
        }
        if (previous is { } last) yield return last;
    }

    private static DateOnly LocalDate(DateTime instant, TimeZoneInfo zone) =>
        DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(instant, zone));
    private static int WeekdayIndex(DayOfWeek day) => ((int)day + 6) % 7;
    private static double Percent(double portion, double total) => total == 0 ? 0 : Math.Round(portion * 100 / total, 2);

    private static string StatusLabel(string status) => status switch
    {
        "pending" => "Ожидает подтверждения",
        "confirmed" => "Подтверждена",
        "arrived" => "Гость пришёл",
        "completed" => "Завершена",
        "cancelled_by_guest" => "Отменена гостем",
        "cancelled_by_staff" => "Отменена рестораном",
        "no_show" => "Неявка",
        _ => status,
    };
}

internal sealed record ReportRestaurant(int Id, string Name, TimeZoneInfo Zone);
