import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AccountPage } from './AccountPage.jsx';
import { HomePage } from './HomePage.jsx';
import { HostessPage } from './HostessPage.jsx';
import { RestaurantEditor, createRestaurantDraft } from './RestaurantEditor.jsx';
import { RestaurantPage } from './RestaurantPage.jsx';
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
  if (pathname === '/hostess') {
    return <HostessPage />;
  }
  if (pathname === '/account') {
    return <AccountPage />;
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

  return <HomePage />;
}

createRoot(document.getElementById('root')).render(<BookingApp />);
