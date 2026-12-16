import React, { useEffect, useState } from 'react';
import { SiteHeader } from './HomePage.jsx';
import './account.css';

const reports = [
  { id: 'hourly', name: 'Загрузка по часам', description: 'Доля занятого времени столов по часам работы.' },
  { id: 'weekdays', name: 'Загрузка по дням недели', description: 'Загрузка столов и количество броней по дням недели.' },
  { id: 'popular', name: 'Популярные столы', description: 'Рейтинг столов по количеству броней и времени занятости.' },
  { id: 'cancellations', name: 'Отмены и неявки', description: 'Количество и доля отмен гостем, отмен рестораном и неявок по дням.' },
  { id: 'bookings', name: 'Список броней', description: 'Дата, время, зал, стол, количество гостей, статус и источник брони.' },
];

export function ReportsPage() {
  const [restaurants, setRestaurants] = useState(null);
  const [restaurantId, setRestaurantId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [loadingError, setLoadingError] = useState('');
  const [downloadError, setDownloadError] = useState('');
  const [downloading, setDownloading] = useState(null);

  useEffect(() => {
    document.title = 'Отчёты · Бронирование столов';
    const request = new AbortController();
    fetch('/api/reports/restaurants', { signal: request.signal })
      .then(async (response) => {
        if (response.status === 401 || response.status === 403)
          throw new Error('Войдите как администратор, чтобы открыть отчёты.');
        if (!response.ok) throw new Error('Не удалось загрузить список ресторанов.');
        const data = await response.json();
        if (request.signal.aborted) return;
        setRestaurants(data.restaurants);
        setRestaurantId(String(data.restaurants[0]?.id ?? ''));
        setFrom(data.restaurants[0]?.from ?? '');
        setTo(data.restaurants[0]?.to ?? '');
      })
      .catch((error) => { if (!request.signal.aborted) setLoadingError(error.message); });
    return () => request.abort();
  }, []);

  async function download(report) {
    if (downloading) return;
    setDownloadError('');
    if (!restaurantId || !from || !to || from > to) {
      setDownloadError('Выберите ресторан и укажите даты начала и окончания периода.');
      return;
    }

    setDownloading(report);
    try {
      const query = new URLSearchParams({ restaurantId, from, to });
      const response = await fetch(`/api/reports/${report}?${query}`);
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new Error(problem?.detail ?? 'Не удалось скачать отчёт.');
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = `${report}-${restaurantId}-${from}-${to}.xlsx`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setDownloadError(error.message);
    } finally {
      setDownloading(null);
    }
  }

  return (
    <div className="home-page account-page">
      <SiteHeader onSignedIn={() => window.location.reload()}
        onSignedOut={() => window.location.replace('/account')} />
      <main className="account-main">
        <p><a className="home-button home-button-secondary" href="/account">В личный кабинет</a></p>
        <h1>Отчёты</h1>
        {loadingError && <p className="home-error" role="alert">{loadingError}</p>}
        {!restaurants && !loadingError && <p role="status">Загружаем рестораны…</p>}
        {restaurants?.length === 0 && <p>Добавьте ресторан, чтобы выгружать отчёты.</p>}
        {restaurants?.length > 0 && (
          <section className="home-panel account-section" aria-label="Выгрузка отчётов">
            <fieldset className="report-filters" disabled={Boolean(downloading)} aria-label="Ресторан и период">
              <label>Ресторан
                <select value={restaurantId} onChange={(event) => setRestaurantId(event.target.value)}>
                  {restaurants.map((restaurant) => <option key={restaurant.id} value={restaurant.id}>{restaurant.name}</option>)}
                </select>
              </label>
              <label>С даты <input type="date" value={from} max={to} onChange={(event) => setFrom(event.target.value)} /></label>
              <label>По дату <input type="date" value={to} min={from} onChange={(event) => setTo(event.target.value)} /></label>
            </fieldset>
            {downloadError && <p className="home-error" role="alert">{downloadError}</p>}
            <table className="report-table">
              <thead><tr><th scope="col">Отчёт</th><th scope="col">Что в нём</th><th scope="col">Excel</th></tr></thead>
              <tbody>
                {reports.map((report) => (
                  <tr key={report.id}>
                    <th scope="row">{report.name}</th>
                    <td>{report.description}</td>
                    <td><button className="home-button" type="button" disabled={Boolean(downloading)}
                      aria-label={`Скачать отчёт «${report.name}»`} onClick={() => download(report.id)}>
                      {downloading === report.id ? 'Готовим…' : 'Скачать'}
                    </button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
      </main>
    </div>
  );
}
