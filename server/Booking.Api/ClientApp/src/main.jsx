import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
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
    </main>
  );
}

const isRoomEditor = window.location.pathname.replace(/\/$/, '') === '/add_room';
createRoot(document.getElementById('root')).render(isRoomEditor ? <RoomEditor /> : <App />);
