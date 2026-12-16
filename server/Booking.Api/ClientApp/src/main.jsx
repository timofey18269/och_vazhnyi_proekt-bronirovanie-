import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AccountPage } from './AccountPage.jsx';
import { HomePage, SiteHeader } from './HomePage.jsx';
import { HostessPage } from './HostessPage.jsx';
import { RestaurantEditor, createRestaurantDraft } from './RestaurantEditor.jsx';
import { RestaurantPage } from './RestaurantPage.jsx';
import { ReportsPage } from './ReportsPage.jsx';
import { RoomEditor } from './RoomEditor.jsx';
import './room-editor.css';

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
  const [hostesses, setHostesses] = useState([]);
  const [editDraft, setEditDraft] = useState(null);
  const [editHostesses, setEditHostesses] = useState([]);
  const [editError, setEditError] = useState('');
  const pathname = route.pathname.replace(/\/$/, '');
  const editing = pathname === '/edit_restaurant';
  const editRestaurantId = editing ? route.searchParams.get('restaurantId') : null;
  const editPath = editRestaurantId ? `/edit_restaurant?restaurantId=${encodeURIComponent(editRestaurantId)}` : '/edit_restaurant';

  function editRoomPath(id) {
    const url = new URL(editPath, window.location.origin);
    url.searchParams.set('room', id);
    return url.pathname + url.search;
  }

  function loadEditDraft({ hostesses, ...restaurant }) {
    setEditDraft(createRestaurantDraft(restaurant));
    setEditHostesses(hostesses);
  }

  useEffect(() => {
    if (!editing) {
      setEditDraft(null);
      setEditHostesses([]);
      setEditError('');
      return;
    }

    setEditDraft(null);
    setEditHostesses([]);
    setEditError('');
    const request = new AbortController();
    const query = editRestaurantId ? `?restaurantId=${encodeURIComponent(editRestaurantId)}` : '';
    fetch(`/api/admin/restaurant${query}`, { signal: request.signal })
      .then(async (response) => {
        if (response.status === 401 || response.status === 403)
          throw new Error('Редактирование доступно владельцу или менеджеру ресторана.');
        if (response.status === 404 || response.status === 400)
          throw new Error('Выберите доступный ресторан в личном кабинете.');
        if (!response.ok) throw new Error('Не удалось загрузить ресторан.');
        const restaurant = await response.json();
        if (!request.signal.aborted) loadEditDraft(restaurant);
      })
      .catch((error) => { if (!request.signal.aborted) setEditError(error.message); });
    return () => request.abort();
  }, [editing, editRestaurantId]);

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

  function returnToRestaurant(target = '/add_restaurant') {
    if (window.history.state?.fromRestaurant) {
      window.history.back();
      return;
    }
    window.history.replaceState(null, '', target);
    setRoute(new URL(window.location.href));
  }

  function roomEditor(currentDraft, updateDraft, id, returnPath) {
    const room = currentDraft.rooms.find((item) => item.id === id);
    return <RoomEditor key={id ?? 'new'} room={room}
      onSignedOut={editing ? leaveEditor : undefined}
      onCancel={() => returnToRestaurant(returnPath)}
      onSave={({ name, plan }) => {
        const saved = { ...room, id: room?.id ?? crypto.randomUUID(), name, plan };
        updateDraft((current) => ({
          ...current,
          rooms: room ? current.rooms.map((item) => item.id === room.id ? saved : item) : [...current.rooms, saved],
        }));
        returnToRestaurant(returnPath);
      }} />;
  }

  function leaveEditor() {
    window.location.replace('/account');
  }

  if (pathname === '/hostess') {
    return <HostessPage />;
  }
  if (pathname === '/account') {
    return <AccountPage />;
  }
  if (pathname === '/account/reports') {
    return <ReportsPage />;
  }
  const restaurant = pathname.match(/^\/restaurants\/(\d+)$/);
  if (restaurant) {
    return <RestaurantPage key={restaurant[1]} restaurantId={restaurant[1]} />;
  }
  if (pathname === '/add_restaurant') {
    return <RestaurantEditor draft={draft} setDraft={setDraft} hostesses={hostesses} setHostesses={setHostesses}
      onAddRoom={() => openRoom('/add_room')}
      onEditRoom={(id) => openRoom(`/add_room?id=${encodeURIComponent(id)}`)} />;
  }

  if (editing) {
    if (!editDraft || (editRestaurantId && String(editDraft.id) !== editRestaurantId)) return <div className="home-page">
      <SiteHeader onSignedIn={() => window.location.reload()} />
      <p className="home-main" role="status">{editError || 'Загружаем ресторан…'}</p>
      {editError && <p className="home-main"><a href="/account">В личный кабинет</a></p>}
    </div>;

    const roomId = route.searchParams.get('room');
    if (roomId === 'new' || editDraft.rooms.some((room) => room.id === roomId))
      return roomEditor(editDraft, setEditDraft, roomId === 'new' ? null : roomId, editPath);

    return <RestaurantEditor editing draft={editDraft} setDraft={setEditDraft}
      hostesses={editHostesses} setHostesses={setEditHostesses} onEditSaved={loadEditDraft}
      onSignedOut={leaveEditor}
      onAddRoom={() => openRoom(editRoomPath('new'))}
      onEditRoom={(id) => openRoom(editRoomPath(id))} />;
  }

  if (pathname === '/add_room') {
    return roomEditor(draft, setDraft, route.searchParams.get('id'));
  }

  return <HomePage />;
}

createRoot(document.getElementById('root')).render(<BookingApp />);
