import React, { useEffect, useState } from 'react';
import { roleNames, SiteHeader } from './HomePage.jsx';
import './account.css';

const statusNames = {
  pending: 'Ожидает подтверждения',
  confirmed: 'Подтверждена',
  arrived: 'Гость пришёл',
  completed: 'Завершена',
  cancelled_by_guest: 'Отменена гостем',
  cancelled_by_staff: 'Отменена рестораном',
  no_show: 'Неявка',
};

function formatBookingTime(booking) {
  const options = { dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' };
  const startsAt = new Date(booking.startsAt);
  const endsAt = new Date(booking.endsAt);
  try {
    return new Intl.DateTimeFormat('ru-RU', { ...options, timeZone: booking.timeZone }).formatRange(startsAt, endsAt);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return `${new Intl.DateTimeFormat('ru-RU', { ...options, timeZone: 'UTC' }).formatRange(startsAt, endsAt)} (UTC)`;
  }
}

function ProfileDetails({ account }) {
  const fields = [
    ['Имя', account.name],
    ['Роль', roleNames[account.role]],
    ['E-mail', account.email ?? 'Не указан'],
  ];
  if (account.role === 'guest') {
    fields.push(['Телефон', account.phone]);
    if (account.consentAt) {
      fields.push(['Дата согласия на обработку данных',
        new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short' }).format(new Date(account.consentAt))]);
    }
  } else if (account.restaurant) {
    fields.push(['Ресторан', account.restaurant]);
  }

  return (
    <section className="home-panel account-section" aria-labelledby="account-profile-heading">
      <h2 id="account-profile-heading">Личная информация</h2>
      <dl className="account-fields">
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function BookingList({ bookings, history = false, onRefresh }) {
  const [confirmId, setConfirmId] = useState(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState(null);
  const headingId = history ? 'account-history-heading' : 'account-bookings-heading';

  async function cancelBooking(id) {
    if (pending) return;
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/auth/account/bookings/${id}/cancel`, { method: 'POST' });
      if (response.status === 401) {
        onRefresh();
        return;
      }
      if (response.status === 409 || response.status === 404) {
        setConfirmId(null);
        setMessage({ error: true, text: 'Эту бронь уже нельзя отменить.' });
        onRefresh();
        return;
      }
      if (!response.ok) throw new Error();
      setConfirmId(null);
      setMessage({ text: 'Бронь отменена.' });
      onRefresh();
    } catch {
      setMessage({ error: true, text: 'Не удалось отменить бронь. Попробуйте ещё раз.' });
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="home-panel account-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{history ? 'История броней' : 'Активные брони'}</h2>
      {message && <p className={message.error ? 'home-error' : 'home-status'}
        role={message.error ? 'alert' : 'status'}>{message.text}</p>}
      {bookings.length === 0 ? <p className="home-status">
        {history ? 'У вас пока нет прошедших или отменённых броней.' : 'У вас пока нет активных броней.'}
      </p> : (
        <ul className="account-bookings">
          {bookings.map((booking) => (
            <li key={booking.id}>
              <div className="account-booking-heading">
                <h3><a href={`/restaurants/${booking.restaurantId}`}>{booking.restaurant}</a></h3>
                <span className="account-booking-status">{statusNames[booking.status]}</span>
              </div>
              <p>{formatBookingTime(booking)}</p>
              <p>{booking.room} · Стол №{booking.tableNumber} · Гостей {booking.guestCount}</p>
              {booking.comment && <p>Комментарий: {booking.comment}</p>}
              <p className="home-status">Номер брони {booking.number}</p>
              {booking.canCancel && (
                <div className="account-booking-actions">
                  {confirmId === booking.id ? (
                    <>
                      <p>Точно отменить эту бронь?</p>
                      <button type="button" className="home-button account-cancel-button" disabled={pending}
                        onClick={() => cancelBooking(booking.id)}>{pending ? 'Отменяем…' : 'Подтвердить отмену'}</button>
                      <button type="button" className="home-button home-button-secondary" disabled={pending}
                        onClick={() => setConfirmId(null)}>Оставить бронь</button>
                    </>
                  ) : (
                    <button type="button" className="home-button account-cancel-button" disabled={pending}
                      onClick={() => { setConfirmId(booking.id); setMessage(null); }}>Отменить бронь</button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function AccountPage() {
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  const [loginRequest, setLoginRequest] = useState(0);

  useEffect(() => {
    document.title = 'Личный кабинет · Бронирование столов';
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/auth/account', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok && response.status !== 401) throw new Error();
        const account = response.ok ? await response.json() : null;
        if (!controller.signal.aborted) setResult({ account });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ error: true });
      });
    return () => controller.abort();
  }, [revision]);

  function signedIn() {
    setResult(null);
    setLoginRequest(0);
    setRevision((current) => current + 1);
  }

  function signedOut() {
    setResult({ account: null });
    setRevision((current) => current + 1);
  }

  return (
    <div className="home-page account-page">
      <SiteHeader loginRequest={loginRequest} onSignedIn={signedIn} onSignedOut={signedOut}
        homeHref={result?.account?.role === 'hostess' ? '/hostess' : '/'} />
      <main className="account-main">
        <h1>Личный кабинет</h1>
        {!result && <p className="home-status" role="status">Загружаем данные…</p>}
        {result?.error && <p className="home-error" role="alert">Не удалось загрузить личный кабинет.</p>}
        {result?.account === null && (
          <div className="home-panel account-section">
            <p>Войдите, чтобы открыть личный кабинет.</p>
            <button type="button" className="home-button"
              onClick={() => setLoginRequest((current) => current + 1)}>Войти</button>
          </div>
        )}
        {result?.account && (
          <>
            <ProfileDetails account={result.account} />
            {result.account.role === 'manager' && (
              <p><a className="home-button" href="/edit_restaurant">Редактировать ресторан</a></p>
            )}
            {result.account.role === 'administrator' && (
              <section className="home-panel account-section" aria-labelledby="owned-restaurants-heading">
                <h2 id="owned-restaurants-heading">Мои рестораны</h2>
                <div className="account-booking-actions">
                  <a className="home-button" href="/add_restaurant">Добавить ресторан</a>
                  <a className="home-button home-button-secondary" href="/account/reports">Отчёты</a>
                </div>
                {result.account.restaurants.length === 0 ? <p>У вас пока нет ресторанов.</p> : (
                  <ul className="account-bookings account-restaurant-list">
                    {result.account.restaurants.map((restaurant) => (
                      <li className="account-booking-heading" key={restaurant.id}>
                        <strong>{restaurant.name}</strong>
                        <a className="home-button home-button-secondary"
                          href={`/edit_restaurant?restaurantId=${restaurant.id}`}>Редактировать</a>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
            {result.account.role === 'guest' && (
              <>
                <BookingList bookings={result.account.bookings}
                  onRefresh={() => setRevision((current) => current + 1)} />
                <BookingList bookings={result.account.history} history />
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}
