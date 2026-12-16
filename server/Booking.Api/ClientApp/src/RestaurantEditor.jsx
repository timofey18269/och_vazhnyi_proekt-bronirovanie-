import React, { useEffect, useRef, useState } from 'react';
import { SiteHeader } from './HomePage.jsx';

const weekdays = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
const defaultHours = { opensAt: '10:00', closesAt: '22:00', closed: false };
const previousBookingDefaults = {
  slotMinutes: 30, durationMinutes: 120, bufferMinutes: 15,
  leadTimeMinutes: 60, lateWaitMinutes: 20,
};
const bookingMinuteFields = [
  { key: 'slotMinutes', label: 'Шаг слотов', min: 1 },
  { key: 'minDurationMinutes', label: 'Минимальная длительность брони', min: 1, required: true },
  { key: 'maxDurationMinutes', label: 'Максимальная длительность брони', min: 1, required: true },
  { key: 'bufferMinutes', label: 'Перерыв между бронями', min: 0 },
  { key: 'leadTimeMinutes', label: 'Минимальное время до начала брони', min: 0 },
  { key: 'lateWaitMinutes', label: 'Время ожидания опоздавшего гостя', min: 0 },
];

export function createRestaurantDraft(saved = {}) {
  const bookingRules = { autoConfirm: false, ...saved.bookingRules };
  if (!saved.bookingRulesVersion && Object.entries(previousBookingDefaults)
    .every(([key, value]) => bookingRules[key] === value)) {
    for (const key of Object.keys(previousBookingDefaults)) delete bookingRules[key];
  }
  const { durationMinutes, ...currentRules } = bookingRules;
  if (currentRules.minDurationMinutes == null && durationMinutes != null) {
    currentRules.minDurationMinutes = durationMinutes;
  }
  return {
    name: '', description: '', address: '', phone: '', timeZone: '',
    weekly: weekdays.map(() => ({ ...defaultHours })), exceptions: [],
    ...saved,
    rooms: (saved.rooms ?? []).map((room) => ({
      ...room, plan: { outline: null, walls: [], openings: [], ...room.plan,
        tables: (room.plan?.tables ?? []).map(({ number, table_id, ...table }) => ({
        number, table_id: table_id ?? null, ...table,
      })) },
    })),
    bookingRules: currentRules,
    bookingRulesVersion: 3,
  };
}

function Hours({ label, hours, onChange }) {
  const equalTimes = !hours.closed && hours.opensAt && hours.opensAt === hours.closesAt;
  const overnight = !hours.closed && hours.opensAt && hours.closesAt && hours.closesAt < hours.opensAt;
  return (
    <div className="restaurant-hours">
      <span className="restaurant-day">{label}</span>
      <label>
        Открытие
        <input aria-label={`${label}, открытие`} type="time" value={hours.opensAt} disabled={hours.closed}
          onChange={(event) => onChange({ opensAt: event.target.value })} />
      </label>
      <label>
        Закрытие
        <input aria-label={`${label}, закрытие`} type="time" value={hours.closesAt} disabled={hours.closed}
          onChange={(event) => onChange({ closesAt: event.target.value })} />
      </label>
      <label className="restaurant-checkbox">
        <input aria-label={`${label}, выходной`} type="checkbox" checked={hours.closed}
          onChange={(event) => onChange({ closed: event.target.checked })} />
        Выходной
      </label>
      {equalTimes && <small className="restaurant-error">Время открытия и закрытия совпадает.</small>}
      {overnight && <small>Закрытие на следующий день.</small>}
    </div>
  );
}

function displayDate(date) {
  return date.split('-').reverse().join('.');
}

export function RestaurantEditor({
  draft, setDraft, hostesses, setHostesses, onAddRoom, onEditRoom, editing, onEditSaved, onSignedOut,
}) {
  const [date, setDate] = useState('');
  const [dateError, setDateError] = useState('');
  const [hostessEmail, setHostessEmail] = useState('');
  const [hostessPassword, setHostessPassword] = useState('');
  const [hostessName, setHostessName] = useState('');
  const [hostessError, setHostessError] = useState('');
  const [hostessIndex, setHostessIndex] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState(null);
  const savingRequest = useRef(false);

  const title = editing ? 'Редактирование ресторана' : 'Добавление ресторана';
  useEffect(() => {
    document.title = `${title} · Бронирование столов`;
  }, [title]);

  function changeField(field, value) {
    setDraft((current) => ({ ...current, [field]: value }));
  }

  function changeBookingRule(key, value) {
    setDraft((current) => ({
      ...current, bookingRules: { ...current.bookingRules, [key]: value },
    }));
  }

  function changeHours(field, index, changes) {
    setDraft((current) => ({
      ...current, [field]: current[field].map((day, i) => i === index ? { ...day, ...changes } : day),
    }));
  }

  function addException(event) {
    event.preventDefault();
    if (!date) return;
    if (draft.exceptions.some((entry) => entry.date === date)) {
      setDateError('Для этой даты уже задано расписание.');
      return;
    }
    setDraft((current) => ({ ...current,
      exceptions: [...current.exceptions, { ...defaultHours, date, reason: '' }]
        .sort((first, second) => first.date.localeCompare(second.date)),
    }));
    setDate('');
    setDateError('');
  }

  function removeRoom(id) {
    setDraft((current) => ({ ...current, rooms: current.rooms.filter((room) => room.id !== id) }));
  }

  function resetHostessForm() {
    setHostessIndex(null);
    setHostessName('');
    setHostessEmail('');
    setHostessPassword('');
    setHostessError('');
  }

  function editHostess(index) {
    const hostess = hostesses[index];
    setHostessIndex(index);
    setHostessName(hostess.fullName);
    setHostessEmail(hostess.email);
    setHostessPassword('');
    setHostessError('');
  }

  function confirmHostess(event) {
    event.preventDefault();
    const email = hostessEmail.trim().toLowerCase();
    const fullName = hostessName.trim();
    if (!fullName) {
      setHostessError('Укажите ФИО хостеса.');
      return;
    }
    if (hostesses.some((hostess, index) => index !== hostessIndex && hostess.email.toLowerCase() === email)) {
      setHostessError('Этот логин уже добавлен.');
      return;
    }
    const previous = hostesses[hostessIndex];
    const password = hostessPassword || previous?.password;
    if ((!previous?.id || password) && (!password || password.length < 8 || !password.trim())) {
      setHostessError('В пароле должно быть не меньше 8 символов.');
      return;
    }
    const confirmed = { ...previous, fullName, email, password };
    setHostesses((current) => hostessIndex === null ? [...current, confirmed]
      : current.map((hostess, index) => index === hostessIndex ? confirmed : hostess));
    resetHostessForm();
    setSaveError('');
    setSaved(null);
  }

  async function saveRestaurant(event) {
    event.preventDefault();
    if (savingRequest.current) return;
    if (hostessName.trim() || hostessEmail.trim() || hostessPassword) {
      setSaveError('Подтвердите хостеса или очистите его поля перед сохранением.');
      return;
    }

    savingRequest.current = true;
    setSaving(true);
    setSaveError('');
    setSaved(null);
    const requestId = editing ? undefined : draft.requestId ?? crypto.randomUUID();
    if (!editing) setDraft((current) => ({ ...current, requestId }));
    try {
      const endpoint = editing ? `/api/admin/restaurant?restaurantId=${draft.id}` : '/api/restaurants';
      const response = await fetch(endpoint, {
        method: editing ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json', ...(editing ? { 'If-Match': `"${draft.version}"` } : {}) },
        body: JSON.stringify({ ...draft, requestId, hostesses }),
      });
      const result = await response.json().catch(() => null);
      if (response.ok && Number.isInteger(result?.id)) {
        if (editing) {
          onEditSaved(result);
          setSaved({ id: result.id, hostesses: 0 });
          return;
        }
        const created = result.hostessesCreated ?? 0;
        if (created !== hostesses.length) {
          setSaveError(`Ресторан №${result.id} сохранён. Сервер не подтвердил создание аккаунтов. Проверьте, что запущена обновлённая версия приложения.`);
          return;
        }
        setDraft(createRestaurantDraft());
        setHostesses([]);
        setSaved({ id: result.id, hostesses: created });
      } else if (response.status === 401 || response.status === 403) {
        setSaveError(editing ? 'Редактирование доступно владельцу или менеджеру ресторана.'
          : 'Создание ресторана доступно администратору.');
      } else {
        setSaveError(Object.values(result?.errors ?? {}).flat()[0]
          ?? result?.detail ?? 'Не удалось сохранить ресторан.');
      }
    } catch {
      setSaveError('Сервер недоступен. Введённые данные остались в форме.');
    } finally {
      savingRequest.current = false;
      setSaving(false);
    }
  }

  return (
    <main className="room-editor restaurant-editor">
      <SiteHeader onSignedOut={onSignedOut} />
      <fieldset className="restaurant-workspace" disabled={saving}>
        <header className="room-heading">
          <h1>{title}</h1>
        </header>
        <form id="restaurant-details-form" className="restaurant-card restaurant-fields"
          aria-labelledby="restaurant-details" onSubmit={saveRestaurant}>
          <h2 id="restaurant-details">О ресторане</h2>
          <label>Название ресторана
            <input required maxLength={100} value={draft.name} onChange={(event) => changeField('name', event.target.value)} />
          </label>
          <label>Описание
            <textarea rows={3} value={draft.description} onChange={(event) => changeField('description', event.target.value)} />
          </label>
          <label>Адрес
            <input required value={draft.address} onChange={(event) => changeField('address', event.target.value)} />
          </label>
          <label>Телефон
            <input required type="tel" value={draft.phone} onChange={(event) => changeField('phone', event.target.value)} />
          </label>
          <label>Часовой пояс
            <input required placeholder="Europe/Samara" value={draft.timeZone}
              onChange={(event) => changeField('timeZone', event.target.value)} />
          </label>
        </form>
        <section className="restaurant-card" aria-labelledby="restaurant-weekly">
          <h2 id="restaurant-weekly">Расписание на неделю</h2>
          {draft.weekly.map((hours, index) => (
            <Hours key={weekdays[index]} label={weekdays[index]} hours={hours}
              onChange={(changes) => changeHours('weekly', index, changes)} />
          ))}
        </section>
        <section className="restaurant-card" aria-labelledby="restaurant-exceptions">
          <h2 id="restaurant-exceptions">Расписание на конкретную дату</h2>
          <p>Расписание на дату имеет приоритет над недельным.</p>
          <form className="restaurant-row" onSubmit={addException}>
            <label>Дата
              <input type="date" value={date} required onChange={(event) => { setDate(event.target.value); setDateError(''); }} />
            </label>
            <button type="submit">Добавить дату</button>
          </form>
          {dateError && <p className="restaurant-error" role="alert">{dateError}</p>}
          {draft.exceptions.map((entry, index) => (
            <div className="restaurant-exception" key={entry.date}>
              <Hours label={displayDate(entry.date)} hours={entry}
                onChange={(changes) => changeHours('exceptions', index, changes)} />
              <div className="restaurant-row">
                <label>Причина
                  <input aria-label={`${displayDate(entry.date)}, причина`} value={entry.reason}
                    onChange={(event) => changeHours('exceptions', index, { reason: event.target.value })} />
                </label>
                <button type="button" aria-label={`Удалить расписание на ${displayDate(entry.date)}`}
                  onClick={() => changeField('exceptions', draft.exceptions.filter((item) => item.date !== entry.date))}>
                  Удалить дату
                </button>
              </div>
            </div>
          ))}
        </section>
        <section className="restaurant-card" aria-labelledby="restaurant-booking">
          <h2 id="restaurant-booking">Правила бронирования</h2>
          <div className="restaurant-booking-rules">
            {bookingMinuteFields.map(({ key, label, min, required }) => (
              <label key={key}>{label}, мин
                <input type="number" form="restaurant-details-form" required={required} step="1"
                  min={key === 'maxDurationMinutes' ? draft.bookingRules.minDurationMinutes ?? min : min}
                  value={draft.bookingRules[key] ?? ''}
                  onChange={(event) => {
                    const minutes = event.target.valueAsNumber;
                    changeBookingRule(key, Number.isFinite(minutes) ? minutes : null);
                  }} />
              </label>
            ))}
          </div>
          <label className="restaurant-auto-confirm">
            <input type="checkbox" checked={draft.bookingRules.autoConfirm}
              onChange={(event) => changeBookingRule('autoConfirm', event.target.checked)} />
            Автоподтверждение брони
          </label>
        </section>
        <section className="restaurant-card" aria-labelledby="restaurant-rooms">
          <h2 id="restaurant-rooms">Залы</h2>
          <button type="button" onClick={onAddRoom}>Добавить зал</button>
          <ul className="restaurant-rooms">
            {draft.rooms.map((room) => (
              <li key={room.id}>
                <strong>{room.name}</strong>
                <div className="restaurant-room-actions">
                  <button type="button" className="restaurant-room-edit" aria-label={`Редактировать зал «${room.name}»`}
                    onClick={() => onEditRoom(room.id)}>Редактировать</button>
                  <button type="button" className="restaurant-room-delete" aria-label={`Удалить зал «${room.name}»`}
                    onClick={() => removeRoom(room.id)}>Удалить</button>
                </div>
              </li>
            ))}
          </ul>
          {!draft.rooms.length && <p>Залов пока нет.</p>}
        </section>
        <section className="restaurant-card" aria-labelledby="restaurant-hostesses">
          <h2 id="restaurant-hostesses">Хостесы</h2>
          <form className="restaurant-row" onSubmit={confirmHostess}>
            <label>ФИО
              <input name="hostess-name" value={hostessName} autoComplete="off" maxLength={150} required
                onChange={(event) => { setHostessName(event.target.value); setHostessError(''); }} />
            </label>
            <label>Логин
              <input type="email" name="hostess-email" placeholder="E-mail" value={hostessEmail}
                autoComplete="off" maxLength={254} required
                onChange={(event) => { setHostessEmail(event.target.value); setHostessError(''); }} />
            </label>
            <label>Пароль
              <input type="password" name="hostess-password" value={hostessPassword}
                placeholder={hostesses[hostessIndex]?.id ? 'Оставьте пустым, чтобы сохранить пароль' : undefined}
                autoComplete="new-password" minLength={8} maxLength={1024} required={hostessIndex === null}
                onChange={(event) => { setHostessPassword(event.target.value); setHostessError(''); }} />
            </label>
            <button type="submit">Подтвердить</button>
            {hostessIndex !== null && <button type="button" onClick={resetHostessForm}>Отмена</button>}
          </form>
          {hostessError && <p className="restaurant-error" role="alert">{hostessError}</p>}
          {hostesses.length > 0 && (
            <>
              <p role="status">{editing ? 'Изменения списка вступят в силу после сохранения ресторана.'
                : 'Хостесы добавлены в черновик. Нажмите «Сохранить» внизу страницы, чтобы создать аккаунты.'}</p>
              <ul className="restaurant-rooms" aria-label="Хостесы для сохранения">
                {hostesses.map(({ fullName, email }, index) => (
                  <li key={email}>
                    <div><strong>{fullName}</strong><div>{email}</div></div>
                    <div className="restaurant-room-actions">
                      {editing && <button type="button" className="restaurant-room-edit"
                        aria-label={`Редактировать хостеса ${email}`} onClick={() => editHostess(index)}>Редактировать</button>}
                      <button type="button" className="restaurant-room-delete" aria-label={`Убрать хостеса ${email}`}
                        onClick={() => {
                          resetHostessForm();
                          setHostesses((current) => current.filter((hostess) => hostess.email !== email));
                        }}>
                        {editing ? 'Удалить' : 'Убрать'}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
        <div className="restaurant-row restaurant-footer">
          <button type="submit" form="restaurant-details-form" className="room-primary" disabled={saving}>
            {saving ? 'Сохраняем…' : 'Сохранить'}
          </button>
          {saveError && <p className="restaurant-error" role="alert">{saveError}</p>}
          {saved && <p role="status">
            Ресторан сохранён. Номер {saved.id}.
            {saved.hostesses > 0 && ` Аккаунтов хостесов создано — ${saved.hostesses}.`}
          </p>}
          {!saveError && !saved && !editing && <p>Черновик хранится в этой вкладке.</p>}
        </div>
      </fieldset>
    </main>
  );
}
