import React, { useEffect, useRef, useState } from 'react';
import { GuestRoomPlan } from './GuestRoomPlan.jsx';
import { SiteHeader } from './HomePage.jsx';
import './restaurant-visit.css';

function TableSearch({ restaurant, saving, onSelect }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [searching, setSearching] = useState(false);
  const request = useRef(null);

  useEffect(() => () => request.current?.abort(), []);

  async function search(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const date = form.get('date');
    const guests = form.get('guests');
    const from = form.get('from');
    const to = form.get('to');
    if (from >= to) {
      setError('Конец интервала должен быть позже начала.');
      return;
    }
    const query = new URLSearchParams({ date, from, to, guests });
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setSearching(true);
    setError('');
    setResult(null);

    try {
      const response = await fetch(`/api/restaurants/${restaurant.id}/tables/available?${query}`,
        { signal: controller.signal });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) throw new Error(data?.detail ?? 'Не удалось найти свободные столы.');
      if (!controller.signal.aborted) setResult({ ...data, date, guests });
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.message);
    } finally {
      if (!controller.signal.aborted) setSearching(false);
    }
  }

  return (
    <section className="home-panel visit-search" aria-labelledby="visit-search-title">
      <h2 id="visit-search-title">Найти свободный стол</h2>
      <form onSubmit={search} onChange={() => { setResult(null); setError(''); }}>
        <fieldset className="visit-search-fields" disabled={saving || searching}>
          <label>Дата
            <input name="date" type="date" defaultValue={restaurant.today}
              min={restaurant.today} max={restaurant.lastDate} required />
          </label>
          <label>Время с
            <input name="from" type="time" required />
          </label>
          <label>Время до
            <input name="to" type="time" required />
          </label>
          <label>Количество гостей
            <input name="guests" type="number" defaultValue="2" min="1" max="20" required />
          </label>
          <button type="submit" className="home-button">{searching ? 'Ищем…' : 'Найти столы'}</button>
        </fieldset>
      </form>
      {error && <p className="home-error" role="alert">{error}</p>}
      {result?.tables.length === 0 && <p className="home-status" role="status">
        На выбранную дату и интервал подходящих столов нет. Попробуйте другой интервал.
      </p>}
      {result?.tables.length > 0 && (
        <ul className="visit-search-results" aria-label="Свободные столы">
          {result.tables.map((table) => (
            <li key={table.id}>
              <strong>Стол №{table.number} · {table.roomName} · до {table.maxGuests} гостей</strong>
              <div className="visit-time-options">
                {table.starts.map((start) => (
                  <button type="button" className="home-button home-button-secondary" disabled={saving}
                    key={start.startsAt} aria-label={`Стол №${table.number}, ${table.roomName}, в ${start.label}`}
                    onClick={() => onSelect(table, { date: result.date, time: start.startsAt, guests: result.guests })}>
                    {start.label}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function BookingForm({ restaurant, table, initial, onRequireLogin, waitingForLogin, saving, setSaving }) {
  const [date, setDate] = useState(initial?.date ?? restaurant.today);
  const [time, setTime] = useState(initial?.time ?? '');
  const [duration, setDuration] = useState(null);
  const [guestCount, setGuestCount] = useState(initial?.guests ?? '1');
  const [comment, setComment] = useState('');
  const [availability, setAvailability] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [message, setMessage] = useState('');
  const [receipt, setReceipt] = useState(null);
  const previousRequest = useRef(null);
  const heading = useRef(null);
  const requestKey = `${date}/${refresh}`;
  const slotResult = availability?.key === requestKey ? availability : null;
  const selectedSlot = slotResult?.slots?.find((slot) => slot.startsAt === time);
  const durationValue = duration ?? (selectedSlot?.minDurationMinutes ?? '');
  const durationMinutes = Number(durationValue);
  const validDuration = selectedSlot && Number.isInteger(durationMinutes)
    && durationMinutes >= selectedSlot.minDurationMinutes && durationMinutes <= selectedSlot.maxDurationMinutes;

  useEffect(() => {
    if (initial) heading.current?.focus();
  }, [initial]);

  useEffect(() => {
    if (!date) return;
    const controller = new AbortController();
    fetch(`/api/restaurants/${restaurant.id}/tables/${table.id}/slots?date=${encodeURIComponent(date)}`,
      { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Не удалось загрузить время для этого стола.');
        const slots = await response.json();
        if (!controller.signal.aborted) setAvailability({ key: requestKey, slots });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setAvailability({ key: requestKey, error: error.message });
      });
    return () => controller.abort();
  }, [restaurant.id, table.id, date, requestKey]);

  async function book(event) {
    event.preventDefault();
    if (!validDuration || saving) return;
    const payload = { tableId: table.id, date, startsAt: time, durationMinutes, guestCount: Number(guestCount), comment };
    const signature = JSON.stringify(payload);
    if (previousRequest.current?.signature !== signature) {
      previousRequest.current = { signature, id: crypto.randomUUID() };
    }

    setMessage('');
    setSaving(true);
    try {
      const response = await fetch(`/api/restaurants/${restaurant.id}/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, requestId: previousRequest.current.id }),
      });
      if (response.status === 401) {
        onRequireLogin();
        return;
      }
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        setMessage(problem?.detail ?? 'Не удалось забронировать стол. Попробуйте ещё раз.');
        if (response.status === 409) {
          setTime('');
          setDuration('');
          setRefresh((current) => current + 1);
        }
        return;
      }
      setReceipt(await response.json());
    } catch {
      setMessage('Не удалось отправить бронь. Попробуйте ещё раз.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="home-panel visit-booking" aria-labelledby="visit-booking-title">
      <h2 id="visit-booking-title" ref={heading} tabIndex={-1}>{`Бронирование стола №${table.number}`}</h2>
      {receipt ? (
        <div role="status">
          <p>{receipt.status === 'confirmed' ? 'Бронь подтверждена.' : 'Бронь ожидает подтверждения ресторана.'}</p>
          <p className="visit-booking-number">Номер брони {receipt.number}</p>
        </div>
      ) : (
        <form onSubmit={book}>
          <fieldset className="visit-booking-fields" disabled={saving}>
            <label htmlFor="visit-booking-date">Дата</label>
            <input type="date" id="visit-booking-date" min={restaurant.today} max={restaurant.lastDate}
              value={date} required onChange={(event) => {
                setDate(event.target.value);
                setTime('');
                setDuration('');
                setMessage('');
              }} />
            <fieldset className="visit-times">
              <legend>Свободное время</legend>
              {date && !slotResult && <p className="home-status" role="status">Проверяем расписание…</p>}
              {slotResult?.error && <div role="alert">
                <p className="home-error">{slotResult.error}</p>
                <button className="home-button home-button-secondary" type="button"
                  onClick={() => setRefresh((current) => current + 1)}>Обновить время</button>
              </div>}
              {slotResult?.slots?.length === 0 && (
                <p className="home-status" role="status">На эту дату нет свободного времени.</p>
              )}
              {time && slotResult?.slots?.length > 0 && !selectedSlot && (
                <p className="home-status" role="status">Выбранное время уже недоступно. Выберите другое.</p>
              )}
              <div className="visit-time-options">
                {slotResult?.slots?.map((slot) => (
                  <label className="visit-time-option" key={slot.startsAt}>
                    <input type="radio" name="visit-time" value={slot.startsAt}
                      checked={time === slot.startsAt} onChange={() => {
                        setTime(slot.startsAt);
                        setDuration(String(Math.max(slot.minDurationMinutes,
                          Math.min(slot.maxDurationMinutes, durationMinutes))));
                      }} />
                    <span>{slot.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <label htmlFor="visit-booking-duration">На сколько бронировать, мин</label>
            <input type="number" id="visit-booking-duration" min={selectedSlot?.minDurationMinutes}
              max={selectedSlot?.maxDurationMinutes} step="1" value={durationValue} disabled={!selectedSlot} required
              aria-describedby="visit-duration-range" onChange={(event) => setDuration(event.target.value)} />
            <small id="visit-duration-range" className="home-status">
              {selectedSlot
                ? `От ${selectedSlot.minDurationMinutes} до ${selectedSlot.maxDurationMinutes} мин`
                : 'Сначала выберите время начала.'}
            </small>
            <label htmlFor="visit-guest-count">Количество гостей</label>
            <input type="number" id="visit-guest-count" min="1" max={table.maxGuests} value={guestCount}
              onChange={(event) => setGuestCount(event.target.value)} required />
            <label htmlFor="visit-booking-comment">Комментарий</label>
            <textarea id="visit-booking-comment" maxLength={500} value={comment}
              onChange={(event) => setComment(event.target.value)} rows={3} />
            <button type="submit" className="home-button" disabled={!validDuration || saving}>
              {saving ? 'Отправляем…' : 'Подтвердить бронь'}
            </button>
          </fieldset>
          {waitingForLogin && <p className="home-status" role="status">Войдите, затем подтвердите бронь.</p>}
          {message && <p className="home-error" role="alert">{message}</p>}
        </form>
      )}
    </section>
  );
}

export function RestaurantPage({ restaurantId }) {
  const [restaurant, setRestaurant] = useState(null);
  const [error, setError] = useState('');
  const [roomId, setRoomId] = useState(null);
  const [selection, setSelection] = useState(null);
  const [loginRequest, setLoginRequest] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/restaurants/${restaurantId}`, { signal: controller.signal })
      .then(async (response) => {
        if (response.status === 404) throw new Error('Ресторан не найден.');
        if (!response.ok) throw new Error('Не удалось загрузить ресторан.');
        const details = await response.json();
        if (!controller.signal.aborted) setRestaurant(details);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [restaurantId]);

  const room = restaurant?.rooms.find((item) => item.id === roomId) ?? restaurant?.rooms[0];
  const table = selection?.table;

  function chooseSearchResult(table, initial) {
    setRoomId(table.roomId);
    setSelection((previous) => ({ table, initial, revision: (previous?.revision ?? 0) + 1 }));
  }
  return (
    <div className="home-page restaurant-visit-page">
      <SiteHeader loginRequest={loginRequest} onSignedIn={() => setLoginRequest(0)} />
      <main className="visit-main">
        {error && <p className="home-error" role="alert">{error}</p>}
        {!error && !restaurant && <p className="home-status" role="status">Загружаем ресторан…</p>}
        {restaurant && <>
          <h1>{restaurant.name}</h1>
          {restaurant.description && <p className="visit-description">{restaurant.description}</p>}
          {room && <TableSearch restaurant={restaurant} saving={saving} onSelect={chooseSearchResult} />}
          <h2 id="visit-rooms-title">Залы</h2>
          {room ? (
            <>
              <div className="visit-rooms" role="group" aria-labelledby="visit-rooms-title">
                {restaurant.rooms.map((item) => (
                  <button type="button" className="home-button home-button-secondary" key={item.id}
                    aria-pressed={room.id === item.id} disabled={saving} onClick={() => {
                      if (room.id === item.id) return;
                      setRoomId(item.id);
                      setSelection(null);
                    }}>{item.name}</button>
                ))}
              </div>
              <div className={`visit-layout${table ? ' visit-with-booking' : ''}`}>
                <section className="home-panel visit-room" aria-label={`Зал «${room.name}»`}>
                  <GuestRoomPlan key={room.id} room={room} selected={table?.id}
                    onSelect={(next) => setSelection((current) => current?.table.id === next.id ? current : { table: next })}
                    disabled={saving} />
                </section>
                {table && <BookingForm key={`${table.id}/${selection.revision ?? 0}`}
                  restaurant={restaurant} table={table} initial={selection.initial} saving={saving}
                  waitingForLogin={loginRequest > 0}
                  setSaving={setSaving} onRequireLogin={() => setLoginRequest((current) => current + 1)} />}
              </div>
            </>
          ) : <p className="home-status">У ресторана пока нет залов для бронирования.</p>}
        </>}
      </main>
    </div>
  );
}
