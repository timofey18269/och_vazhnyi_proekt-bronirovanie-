import React, { useEffect, useRef, useState } from 'react';
import './home.css';

export const roleNames = {
  guest: 'Гость',
  hostess: 'Хостес',
  administrator: 'Администратор',
  manager: 'Руководитель',
};

function AccountMenu({ loginRequest, onSignedIn, onSignedOut }) {
  const [open, setOpen] = useState(false);
  const [account, setAccount] = useState(null);
  const role = account?.role;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const menu = useRef(null);
  const trigger = useRef(null);
  const panel = useRef(null);
  const sessionRequest = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    sessionRequest.current = controller;
    fetch('/api/auth/me', { signal: controller.signal })
      .then(async (response) => {
        if (response.ok && !controller.signal.aborted) {
          const profile = await response.json();
          if (!controller.signal.aborted) setAccount(profile);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!loginRequest) return;
    sessionRequest.current?.abort();
    setAccount(null);
    setError('');
    setOpen(true);
  }, [loginRequest]);

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector('input, a, button')?.focus();

    function outside(event) {
      if (!menu.current?.contains(event.target)) setOpen(false);
    }

    function onKey(event) {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    }

    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, role]);

  async function signIn(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    sessionRequest.current?.abort();
    setPending(true);
    setError('');
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login: form.get('login'), password: form.get('password') }),
      });
      if (response.status === 400 || response.status === 401) {
        setError('Проверьте логин и пароль.');
        return;
      }
      if (response.status === 429) {
        const minutes = Math.ceil(Number(response.headers.get('Retry-After')) / 60) || 15;
        setError(`Слишком много попыток. Повторите через ${minutes} мин.`);
        return;
      }
      if (!response.ok) throw new Error();
      const profile = await response.json();
      if (profile.role === 'hostess') {
        window.location.replace('/hostess');
        return;
      }
      setAccount(profile);
      setOpen(false);
      onSignedIn?.();
      trigger.current?.focus();
    } catch {
      setError('Не удалось войти. Попробуйте позже.');
    } finally {
      setPending(false);
    }
  }

  async function signOut() {
    sessionRequest.current?.abort();
    setPending(true);
    setError('');
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' });
      if (!response.ok) throw new Error();
      if (role === 'hostess') {
        window.location.replace('/');
        return;
      }
      setAccount(null);
      setOpen(false);
      onSignedOut?.();
      trigger.current?.focus();
    } catch {
      setError('Не удалось выйти. Попробуйте ещё раз.');
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="home-account" ref={menu}>
      {account && (
        <div className="home-account-profile">
          <strong title={account.name}>{account.name}</strong>
          {account.email && <span title={account.email}>{account.email}</span>}
        </div>
      )}
      <div className="home-account-badge">
        <button type="button" className="home-account-trigger" ref={trigger}
          aria-label="Личный кабинет" aria-expanded={open} aria-controls="home-account-panel"
          onClick={() => { setError(''); setOpen(!open); }}>
          <span className="home-account-icon" aria-hidden="true" />
        </button>
        {roleNames[role] && <span className="home-account-role" role="status">{roleNames[role]}</span>}
      </div>
      <section className="home-panel home-account-panel" id="home-account-panel"
        aria-labelledby="home-account-title" hidden={!open} ref={panel}>
        <h2 id="home-account-title">{role ? 'Личный кабинет' : 'Вход в личный кабинет'}</h2>
        {role ? (
          <div className="home-account-actions">
            <a className="home-button" href="/account">Открыть личный кабинет</a>
            {(role === 'administrator' || role === 'manager') &&
              <a className="home-button" href="/add_restaurant">Добавить ресторан</a>}
            <button type="button" className="home-button home-button-secondary" onClick={signOut}
              disabled={pending}>Выйти</button>
          </div>
        ) : (
          <form className="home-account-actions" onSubmit={signIn}>
            <label>Логин
              <input name="login" placeholder="Телефон +7 или e-mail" autoComplete="username"
                maxLength={254} required />
            </label>
            <label>Пароль
              <input name="password" type="password" autoComplete="current-password"
                maxLength={1024} required />
            </label>
            <button type="submit" className="home-button" disabled={pending}>
              {pending ? 'Входим…' : 'Войти'}
            </button>
          </form>
        )}
        {error && <p className="home-error" role="alert">{error}</p>}
      </section>
    </div>
  );
}

export function SiteHeader({ loginRequest, onSignedIn, onSignedOut, homeHref = '/' }) {
  return (
    <header className="room-topbar home-topbar">
      <a href={homeHref}>Бронирование столов</a>
      <AccountMenu loginRequest={loginRequest} onSignedIn={onSignedIn} onSignedOut={onSignedOut} />
    </header>
  );
}

export function HomePage() {
  const [name, setName] = useState('');
  const [search, setSearch] = useState({ name: '' });
  const [result, setResult] = useState(null);
  const [status, setStatus] = useState('loading');

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ name: search.name });
    fetch(`/api/restaurants?${params}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (controller.signal.aborted) return;
        setResult(data);
        setStatus('ready');
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('error');
      });
    return () => controller.abort();
  }, [search]);

  function submit(event) {
    event.preventDefault();
    setStatus('loading');
    setSearch({ name: name.trim() });
  }

  return (
    <div className="home-page">
      <SiteHeader />
      <main className="home-main">
        <form className="home-panel home-search" role="search" onSubmit={submit}>
          <h1>Рестораны</h1>
          <div className="home-search-row">
            <input id="restaurant-name" type="search" aria-label="Название ресторана" value={name} maxLength={200}
              onChange={(event) => setName(event.target.value)} placeholder="Введите название" />
            <button type="submit" className="home-button">Найти</button>
          </div>
        </form>
        {status === 'loading' && <p className="home-status" role="status">Загружаем рестораны…</p>}
        {status === 'error' && <p className="home-status home-error" role="alert">
          Не удалось загрузить рестораны. Попробуйте поиск ещё раз.
        </p>}
        {status === 'ready' && (result.restaurants.length ? (
          <>
            <ul className="home-restaurants" aria-label="Рестораны">
              {result.restaurants.map((restaurant) => (
                <li className="home-panel home-restaurant" key={restaurant.id}>
                  <h2><a href={`/restaurants/${restaurant.id}`}>{restaurant.name}</a></h2>
                  {restaurant.address && <p className="home-status">{restaurant.address}</p>}
                  {restaurant.description && <p>{restaurant.description}</p>}
                </li>
              ))}
            </ul>
            {result.hasMore && <p className="home-status">Показаны первые 100 ресторанов. Уточните название для поиска.</p>}
          </>
        ) : (
          <p className="home-status" role="status">
            {search.name ? 'Рестораны с таким названием не найдены.' : 'Ресторанов пока нет.'}
          </p>
        ))}
      </main>
    </div>
  );
}
