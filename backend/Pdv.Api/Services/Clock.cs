namespace Pdv.Api.Services;

/// <summary>Datas são gravadas em UTC; relatórios usam o fuso de Brasília.</summary>
public static class Clock
{
    public static readonly TimeZoneInfo Zone = Resolve();

    private static TimeZoneInfo Resolve()
    {
        try { return TimeZoneInfo.FindSystemTimeZoneById("America/Sao_Paulo"); }
        catch (TimeZoneNotFoundException) { return TimeZoneInfo.CreateCustomTimeZone("BRT", TimeSpan.FromHours(-3), "BRT", "BRT"); }
    }

    public static DateTime ToLocal(DateTime utc) => TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(utc, DateTimeKind.Utc), Zone);
    public static DateOnly Today() => DateOnly.FromDateTime(ToLocal(DateTime.UtcNow));
    public static DateTime StartOfDayUtc(DateOnly day) => LocalToUtc(day, TimeOnly.MinValue);

    public static DateTime LocalToUtc(DateOnly day, TimeOnly time) =>
        TimeZoneInfo.ConvertTimeToUtc(day.ToDateTime(time, DateTimeKind.Unspecified), Zone);

    /// <summary>
    /// Período dos relatórios em horário de Brasília, convertido para UTC (fim exclusivo).
    /// Sem horário: dia inteiro. Horário de fim inclui aquele minuto (23:59 vai até 23:59:59).
    /// Fim antes do início (ex.: 18/12 18:00 até 18/12 03:00) = madrugada do dia seguinte, como num turno de bar.
    /// </summary>
    public static ReportPeriod Period(DateOnly? from, DateOnly? to, TimeOnly? fromTime, TimeOnly? toTime)
    {
        var f = from ?? Today();
        var t = to ?? f;
        if (t < f) (f, t) = (t, f);

        var start = f.ToDateTime(fromTime ?? TimeOnly.MinValue);
        var end = toTime is { } tt ? t.ToDateTime(tt).AddMinutes(1) : t.AddDays(1).ToDateTime(TimeOnly.MinValue);
        if (end <= start) end = end.AddDays(1);

        var startUtc = TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(start, DateTimeKind.Unspecified), Zone);
        var endUtc = TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(end, DateTimeKind.Unspecified), Zone);
        // Dias cobertos (para o gráfico por dia): do dia do início até o dia do último instante incluído.
        var lastDay = DateOnly.FromDateTime(end.AddTicks(-1));
        return new ReportPeriod(DateOnly.FromDateTime(start), lastDay, startUtc, endUtc);
    }
}

/// <param name="FirstDay">Primeiro dia (local) do período.</param>
/// <param name="LastDay">Último dia (local) do período.</param>
/// <param name="StartUtc">Início, inclusive.</param>
/// <param name="EndUtc">Fim, exclusivo.</param>
public record ReportPeriod(DateOnly FirstDay, DateOnly LastDay, DateTime StartUtc, DateTime EndUtc);
