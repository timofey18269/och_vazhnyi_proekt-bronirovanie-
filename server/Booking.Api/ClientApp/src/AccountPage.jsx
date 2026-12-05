import React, { useEffect, useState } from 'react';
import { roleNames, SiteHeader } from './HomePage.jsx';
import './account.css';

const statusNames = {
  pending: 'Ожидает подтверждения',
  confirmed: 'Подтверждена',
  arrived: 'Гость пришёл',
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

function ActiveBookings({ bookings }) {
  return (
    <section className="home-panel account-section" aria-labelledby="account-bookings-heading">
      <h2 id="account-bookings-heading">Активные брони</h2>
      {bookings.length === 0 ? <p className="home-status">У вас пока нет активных броней.</p> : (
        <ul className="account-bookings">
          {bookings.map((booking) => (
            <li key={booking.number}>
              <div className="account-booking-heading">
                <h3><a href={`/restaurants/${booking.restaurantId}`}>{booking.restaurant}</a></h3>
                <span className="account-booking-status">{statusNames[booking.status]}</span>
              </div>
              <p>{formatBookingTime(booking)}</p>
              <p>{booking.room} · Стол №{booking.tableNumber} · Гостей {booking.guestCount}</p>
              {booking.comment && <p>Комментарий: {booking.comment}</p>}
              <p className="home-status">Номер брони {booking.number}</p>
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
            {result.account.role === 'guest' && <ActiveBookings bookings={result.account.bookings} />}
          </>
        )}
      </main>
    </div>
  );
}
