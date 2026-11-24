import React, { useEffect, useState } from 'react';

const weekdays = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
const defaultHours = { opensAt: '10:00', closesAt: '22:00', closed: false };
const previousBookingDefaults = {
  slotMinutes: 30, durationMinutes: 120, bufferMinutes: 15,
  leadTimeMinutes: 60, lateWaitMinutes: 20,
};
const bookingMinuteFields = [
  { key: 'slotMinutes', label: 'Шаг слотов', min: 1 },
  { key: 'durationMinutes', label: 'Стандартная длительность брони', min: 1 },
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
  return {
    name: '', description: '', weekly: weekdays.map(() => ({ ...defaultHours })), exceptions: [], rooms: [],
    ...saved,
    bookingRules,
    bookingRulesVersion: 2,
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

export function RestaurantEditor({ draft, setDraft, onAddRoom, onEditRoom }) {
  const [date, setDate] = useState('');
  const [dateError, setDateError] = useState('');

  useEffect(() => {
    document.title = 'Добавление ресторана · Бронирование столов';
  }, []);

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

  return (
    <main className="room-editor restaurant-editor">
      <header className="room-topbar"><a href="/">Бронирование столов</a></header>
      <div className="restaurant-workspace">
        <header className="room-heading">
          <h1>Добавление ресторана</h1>
        </header>
        <section className="restaurant-card restaurant-fields" aria-labelledby="restaurant-details">
          <h2 id="restaurant-details">О ресторане</h2>
          <label>Название ресторана
            <input value={draft.name} onChange={(event) => changeField('name', event.target.value)} />
          </label>
          <label>Описание
            <textarea rows={3} value={draft.description} onChange={(event) => changeField('description', event.target.value)} />
          </label>
        </section>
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
            {bookingMinuteFields.map(({ key, label, min }) => (
              <label key={key}>{label}, мин
                <input type="number" min={min} step="1" value={draft.bookingRules[key] ?? ''}
                  onChange={(event) => {
                    const minutes = event.target.valueAsNumber;
                    changeBookingRule(key, Number.isFinite(minutes) ? Math.max(min, Math.trunc(minutes)) : null);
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
        <div className="restaurant-row restaurant-footer">
          <button type="button" className="room-primary">Сохранить</button>
          <p>Черновик хранится в этой вкладке.</p>
        </div>
      </div>
    </main>
  );
}
