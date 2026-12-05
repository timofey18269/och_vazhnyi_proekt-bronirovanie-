import React, { useEffect, useState } from 'react';
import { GuestRoomPlan } from './GuestRoomPlan.jsx';
import { SiteHeader } from './HomePage.jsx';
import './hostess.css';

const statuses = {
  pending: 'Ожидает подтверждения',
  confirmed: 'Подтверждена',
  arrived: 'Гость пришёл',
  completed: 'Завершена',
  no_show: 'Неявка',
};

function shortDate(value) {
  return value.slice(0, 10).split('-').reverse().join('.');
}

function bookingTime(booking, date) {
  const display = (value) => value.startsWith(date)
    ? value.slice(11, 16) : `${shortDate(value)} ${value.slice(11, 16)}`;
  return `${display(booking.startsAtLocal)}–${display(booking.endsAtLocal)}`;
}

function BookingList({ bookings, date, selected, choose, disabled }) {
  if (!bookings.length) return <p className="home-status">На эту дату броней нет.</p>;
  return (
    <ul className="hostess-booking-list">
      {bookings.map((booking) => (
        <li key={booking.id}>
          <button type="button" className="hostess-booking-row" aria-pressed={selected === booking.id}
            disabled={disabled} onClick={() => choose(booking)}>
            <strong>{bookingTime(booking, date)}</strong>
            <span>{booking.guestName ?? 'Гость без аккаунта'} · Стол №{booking.tableNumber}</span>
            <span className="home-status">{statuses[booking.status]}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function BookingDetails({ booking, date, busy, setBusy, onChanged, onExpired }) {
  const [mode, setMode] = useState(null);
  const [draft, setDraft] = useState(null);
  const [message, setMessage] = useState('');
  const [reason, setReason] = useState('');
  const editable = booking.status === 'pending' || booking.status === 'confirmed';

  function startEdit() {
    setMode('edit');
    setMessage('');
    setDraft({
      version: booking.version,
      start: booking.startsAtLocal.slice(0, 16),
      duration: booking.durationMinutes,
      guests: booking.guestCount,
      comment: booking.comment ?? '',
    });
  }

  async function change(action) {
    if (busy) return;
    const version = action === 'edit' ? draft.version : booking.version;
    const data = { action, version };
    if (action === 'cancel') data.reason = reason;
    if (action === 'edit') {
      data.startsAtLocal = draft.start === booking.startsAtLocal.slice(0, 16) ? null : draft.start;
      data.durationMinutes = Number(draft.duration) === booking.durationMinutes ? null : Number(draft.duration);
      data.guestCount = Number(draft.guests);
      data.comment = draft.comment;
    }

    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(`/api/hostess/bookings/${booking.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      if (response.status === 401) {
        onExpired();
        return;
      }
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        setMessage(problem?.detail ?? 'Не удалось изменить бронь.');
        return;
      }
      setMode(null);
      onChanged(action);
    } catch {
      setMessage('Не удалось отправить изменения. Попробуйте ещё раз.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="home-panel hostess-panel hostess-details" aria-label="Карточка брони">
      <h2>Бронь</h2>
      <p className="hostess-booking-number">{booking.number}</p>
      <dl className="hostess-booking-facts">
        <dt>Статус</dt><dd>{statuses[booking.status]}</dd>
        <dt>Гость</dt><dd>{booking.guestName ?? 'Гость без аккаунта'}</dd>
        {booking.guestPhone && <><dt>Телефон</dt><dd>{booking.guestPhone}</dd></>}
        <dt>Зал и стол</dt><dd>{booking.room} · №{booking.tableNumber}</dd>
        <dt>Время</dt><dd>{bookingTime(booking, date)}</dd>
        <dt>Гостей</dt><dd>{booking.guestCount}</dd>
        {booking.comment && <><dt>Комментарий</dt><dd>{booking.comment}</dd></>}
      </dl>

      {mode === 'edit' && (
        <form className="hostess-edit" onSubmit={(event) => { event.preventDefault(); change('edit'); }}>
          <fieldset disabled={busy}>
            <label>Начало по времени ресторана
              <input type="datetime-local" value={draft.start} required
                onChange={(event) => setDraft({ ...draft, start: event.target.value })} />
            </label>
            <label>Длительность, мин
              <input type="number" min="1" value={draft.duration} required
                onChange={(event) => setDraft({ ...draft, duration: event.target.value })} />
            </label>
            <label>Количество гостей
              <input type="number" min="1" max={booking.maxGuests} value={draft.guests} required
                onChange={(event) => setDraft({ ...draft, guests: event.target.value })} />
            </label>
            <label>Комментарий
              <textarea rows={3} maxLength={500} value={draft.comment}
                onChange={(event) => setDraft({ ...draft, comment: event.target.value })} />
            </label>
            <div className="hostess-actions">
              <button type="submit" className="home-button">Сохранить</button>
              <button type="button" className="home-button home-button-secondary"
                onClick={() => { setMode(null); setMessage(''); }}>Закрыть</button>
            </div>
          </fieldset>
        </form>
      )}
      {mode === 'cancel' && (
        <form className="hostess-edit" onSubmit={(event) => { event.preventDefault(); change('cancel'); }}>
          <fieldset disabled={busy}>
            <label>Причина отмены
              <textarea maxLength={500} value={reason} rows={3} required
                onChange={(event) => setReason(event.target.value)} />
            </label>
            <div className="hostess-actions">
              <button type="submit" className="home-button hostess-danger" disabled={!reason.trim()}>Отменить бронь</button>
              <button type="button" className="home-button home-button-secondary"
                onClick={() => { setMode(null); setMessage(''); }}>Назад</button>
            </div>
          </fieldset>
        </form>
      )}
      {!mode && editable && (
        <div className="hostess-actions">
          {booking.status === 'pending' && <button type="button" className="home-button" disabled={busy}
            onClick={() => change('confirm')}>Подтвердить</button>}
          <button type="button" className="home-button home-button-secondary" disabled={busy}
            onClick={startEdit}>Редактировать</button>
          <button type="button" className="home-button home-button-secondary hostess-danger" disabled={busy}
            onClick={() => { setMode('cancel'); setReason(''); setMessage(''); }}>Удалить</button>
        </div>
      )}
      {message && <p className="home-error" role="alert">{message}</p>}
    </section>
  );
}

export function HostessPage() {
  const [date, setDate] = useState('');
  const [answer, setAnswer] = useState(null);
  const [revision, setRevision] = useState(0);
  const [roomId, setRoomId] = useState(null);
  const [tableId, setTableId] = useState(null);
  const [bookingId, setBookingId] = useState(null);
  const [loginRequest, setLoginRequest] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    document.title = 'Рабочее место хостеса · Бронирование столов';
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function refresh() {
      const query = date ? `?date=${encodeURIComponent(date)}` : '';
      try {
        const response = await fetch(`/api/hostess${query}`, { signal: controller.signal });
        if (response.status === 401 || response.status === 403) {
          if (!controller.signal.aborted) setAnswer({ date, status: response.status });
          return;
        }
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!controller.signal.aborted) setAnswer({ date, data });
      } catch {
        if (!controller.signal.aborted) setAnswer((previous) => ({
          date, data: previous?.date === date ? previous.data : null, error: true,
        }));
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 3000);
    }
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [date, revision]);

  const current = answer?.date === date ? answer : null;
  const data = current?.data;
  const room = data?.rooms.find((item) => item.id === roomId) ?? data?.rooms[0];
  const table = room?.tables.find((item) => item.id === tableId);
  const booking = data?.bookings.find((item) => item.id === bookingId);

  function choose(item) {
    setRoomId(item.roomId);
    setTableId(item.tableId);
    setBookingId(item.id);
    setNotice('');
  }

  function changed(action) {
    setNotice({ confirm: 'Бронь подтверждена.', cancel: 'Бронь отменена.', edit: 'Изменения сохранены.' }[action]);
    if (action === 'cancel') setBookingId(null);
    setRevision((value) => value + 1);
  }

  return (
    <div className="home-page hostess-page">
      <SiteHeader loginRequest={loginRequest} homeHref={data || answer?.data ? '/hostess' : '/'} />
      <main className="hostess-main">
        <div className="hostess-heading">
          <div>
            <h1>Рабочее место хостеса</h1>
            {answer?.data && <p>{answer.data.restaurant}</p>}
          </div>
          {answer?.data && <label>Дата
            <input type="date" value={date || answer.data.date} disabled={busy}
              onChange={(event) => {
                if (!event.target.value) return;
                setDate(event.target.value);
                setBookingId(null);
                setNotice('');
              }} />
          </label>}
        </div>
        {!current && <p className="home-status" role="status">Загружаем брони и схему…</p>}
        {current?.status === 401 && <section className="home-panel hostess-panel">
          <p>Войдите в аккаунт хостеса.</p>
          <button type="button" className="home-button" onClick={() => setLoginRequest((value) => value + 1)}>Войти</button>
        </section>}
        {current?.status === 403 && <p className="home-error" role="alert">Эта страница доступна хостесу.</p>}
        {current?.error && <p className="home-error" role="alert">Не удалось обновить данные. Повторяем запрос…</p>}
        {notice && <p role="status" className="hostess-notice">{notice}</p>}
        {data && (
          <div className="hostess-layout">
            <section className="home-panel hostess-panel">
              <h2>Брони на {shortDate(data.date)}</h2>
              <BookingList bookings={data.bookings} date={data.date} selected={bookingId} choose={choose} disabled={busy} />
            </section>
            <section className="home-panel hostess-panel hostess-plan">
              <h2>Схема зала</h2>
              {room ? <>
                <div className="visit-rooms" role="group" aria-label="Залы ресторана">
                  {data.rooms.map((item) => (
                    <button type="button" key={item.id} className="home-button home-button-secondary"
                      aria-pressed={room.id === item.id} disabled={busy} onClick={() => {
                        if (room.id === item.id) return;
                        setRoomId(item.id);
                        setTableId(null);
                        setBookingId(null);
                        setNotice('');
                      }}>{item.name}</button>
                  ))}
                </div>
                <GuestRoomPlan key={room.id} room={room} selected={tableId} disabled={busy} onSelect={(item) => {
                  if (tableId === item.id) return;
                  setTableId(item.id);
                  setBookingId(null);
                  setNotice('');
                }} />
              </> : <p className="home-status">У ресторана пока нет залов.</p>}
            </section>
            <div className="hostess-side">
              <section className="home-panel hostess-panel" aria-label="Карточка стола">
                {table ? <>
                  <h2>Стол №{table.number}</h2>
                  <p className="home-status">Мест до {table.maxGuests}</p>
                  <BookingList bookings={data.bookings.filter((item) => item.tableId === table.id)}
                    date={data.date} selected={bookingId} choose={choose} disabled={busy} />
                </> : <p className="home-status">Выберите стол на схеме.</p>}
              </section>
              {booking && <BookingDetails key={booking.id} booking={booking} date={data.date}
                busy={busy} setBusy={setBusy} onChanged={changed}
                onExpired={() => setRevision((value) => value + 1)} />}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
