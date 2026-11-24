import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { RestaurantEditor, createRestaurantDraft } from './RestaurantEditor.jsx';
import { RoomEditor } from './RoomEditor.jsx';
import './room-editor.css';

function App() {
  const [status, setStatus] = useState('');
  const [checking, setChecking] = useState(false);

  async function checkApi() {
    setChecking(true);
    setStatus('Проверяем API…');

    try {
      const response = await fetch('/api/health', { cache: 'no-store' });
      if (!response.ok) {
        setStatus(`Ошибка API (HTTP ${response.status}).`);
        return;
      }

      const result = await response.json();
      setStatus(result.status === 'ok' ? 'API работает' : 'API вернул неожиданный ответ.');
    } catch {
      setStatus('Не удалось проверить API.');
    } finally {
      setChecking(false);
    }
  }

  return (
    <main>
      <h1>Сервис бронирования столов</h1>
      <p>React работает</p>
      <button type="button" onClick={checkApi} disabled={checking}>
        Проверить API
      </button>
      <p role="status">{status}</p>
      <p><a href="/add_room">Открыть редактор зала</a></p>
      <p><a href="/add_restaurant">Добавить ресторан</a></p>
    </main>
  );
}

const draftKey = 'booking.restaurant-draft.v1';

function readDraft() {
  try {
    return createRestaurantDraft(JSON.parse(sessionStorage.getItem(draftKey)) ?? {});
  } catch {
    return createRestaurantDraft();
  }
}

function BookingApp() {
  const [route, setRoute] = useState(() => new URL(window.location.href));
  const [draft, setDraft] = useState(readDraft);

  useEffect(() => {
    const updateRoute = () => setRoute(new URL(window.location.href));
    window.addEventListener('popstate', updateRoute);
    return () => window.removeEventListener('popstate', updateRoute);
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(draftKey, JSON.stringify(draft));
    } catch {
      // The current draft remains available in React state.
    }
  }, [draft]);

  function openRoom(path) {
    window.history.pushState({ fromRestaurant: true }, '', path);
    setRoute(new URL(window.location.href));
  }

  function returnToRestaurant() {
    if (window.history.state?.fromRestaurant) {
      window.history.back();
      return;
    }
    window.history.replaceState(null, '', '/add_restaurant');
    setRoute(new URL(window.location.href));
  }

  const pathname = route.pathname.replace(/\/$/, '');
  if (pathname === '/add_restaurant') {
    return <RestaurantEditor draft={draft} setDraft={setDraft}
      onAddRoom={() => openRoom('/add_room')}
      onEditRoom={(id) => openRoom(`/add_room?id=${encodeURIComponent(id)}`)} />;
  }

  if (pathname === '/add_room') {
    const id = route.searchParams.get('id');
    const room = draft.rooms.find((item) => item.id === id);
    return <RoomEditor key={id ?? 'new'} room={room}
      onCancel={returnToRestaurant}
      onSave={({ name, plan }) => {
        const saved = { id: room?.id ?? crypto.randomUUID(), name, plan };
        setDraft((current) => ({
          ...current,
          rooms: room ? current.rooms.map((item) => item.id === room.id ? saved : item) : [...current.rooms, saved],
        }));
        returnToRestaurant();
      }} />;
  }

  return <App />;
}

createRoot(document.getElementById('root')).render(<BookingApp />);
