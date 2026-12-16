import React, { Fragment, memo, useEffect, useMemo, useRef, useState } from 'react';
import { Circle, Group, Layer, Line, Path, Shape, Stage } from 'react-konva';
import { SiteHeader } from './HomePage.jsx';
import { TableGraphic, TablesPanel, tableDefaults } from './RoomTables.jsx';
import {
  bendFromPoint, bendHandle, clampPoint, distance, edgeCommand, gridSize, minOpeningHalfWidth,
  openingCenterAfterMove, openingLimit, openingPoints, openingsOnWall, outlineEdges, outlinePolygon, planError, planHeight,
  planWidth, snapToPlan, wallOffset, wallTrack, withinPolygon,
} from './room-geometry.js';

const emptyPlan = { outline: null, walls: [], openings: [], tables: [] };
const zoomLevels = [0.75, 0.875, 1, 1.25, 1.5, 2];
const tools = [
  { id: 'select', title: 'Выбор' },
  { id: 'polygon', title: 'Контур по точкам' },
  { id: 'wall', title: 'Внутренняя стена' },
  { id: 'door', title: 'Дверь' },
  { id: 'window', title: 'Окно' },
];
const openingTypes = {
  door: { title: 'Дверь', halfWidth: 20, deleteLabel: 'Удалить дверь' },
  window: { title: 'Окно', halfWidth: 26, deleteLabel: 'Удалить окно' },
};
const ink = '#183b39';
const accent = '#087d70';
const wallWidth = 3;
const black = '#161616';

function usePlan(initialPlan) {
  const [history, setHistory] = useState({ plans: [initialPlan], index: 0 });
  function commit(plan) {
    setHistory(({ plans, index }) => ({
      plans: [...plans.slice(0, index + 1), plan],
      index: index + 1,
    }));
  }
  function step(delta) {
    setHistory(({ plans, index }) => ({
      plans, index: Math.max(0, Math.min(plans.length - 1, index + delta)),
    }));
  }
  return {
    plan: history.plans[history.index], commit, step,
    canUndo: history.index > 0, canRedo: history.index < history.plans.length - 1,
  };
}

function moveTo(point) {
  return `M ${point.x} ${point.y}`;
}

function edgePath(edge) {
  return `${moveTo(edge.start)} ${edgeCommand(edge)}`;
}

function sameSelection(first, second) {
  return Boolean(first && second && first.kind === second.kind && first.index === second.index);
}

export function DoorSymbol({ opening, track, points, scale }) {
  const start = points[0];
  const end = points.at(-1);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const chordLength = Math.hypot(dx, dy) || 1;
  const rise = 7;
  const normalX = rise * dy / chordLength;
  const normalY = -rise * dx / chordLength;
  const leftTip = [start.x + 0.43 * dx + normalX, start.y + 0.43 * dy + normalY];
  const rightTip = [end.x - 0.43 * dx + normalX, end.y - 0.43 * dy + normalY];
  const dashLength = 7;
  const dashGap = 5;
  const endPadding = 3;
  const dashPitch = dashLength + dashGap;
  const dashCount = Math.max(0, Math.floor((2 * (opening.halfWidth - endPadding) + dashGap) / dashPitch));

  return (
    <>
      {Array.from({ length: dashCount }, (_, index) => (
        <Line key={index} points={openingPoints(track, {
          center: opening.center + (index - (dashCount - 1) / 2) * dashPitch / track.length,
          halfWidth: dashLength / 2,
        }).flatMap(({ x, y }) => [x, y])}
          stroke="#167a3d" strokeWidth={2 / scale} lineCap="round" />
      ))}
      <Line points={[start.x, start.y, ...leftTip]} stroke={black} strokeWidth={3 / scale} lineCap="round" />
      <Line points={[end.x, end.y, ...rightTip]} stroke={black} strokeWidth={3 / scale} lineCap="round" />
      <Circle x={start.x} y={start.y} radius={3 / scale} fill={black} />
      <Circle x={end.x} y={end.y} radius={3 / scale} fill={black} />
    </>
  );
}

const GridDots = memo(function GridDots({ width, height, scale, originX, originY }) {
  const radius = 0.9 / scale;
  const firstX = Math.floor(-originX / scale / gridSize) * gridSize;
  const firstY = Math.floor(-originY / scale / gridSize) * gridSize;
  const lastX = (width - originX) / scale + radius;
  const lastY = (height - originY) / scale + radius;

  return (
    <Layer listening={false}>
      <Shape fill="#71978f" stroke="#e9f7f3" strokeWidth={0.45 / scale} sceneFunc={(context, shape) => {
        context.beginPath();
        for (let y = firstY; y <= lastY; y += gridSize) {
          for (let x = firstX; x <= lastX; x += gridSize) {
            context.moveTo(x + radius, y);
            context.arc(x, y, radius, 0, 2 * Math.PI);
          }
        }
        context.fillStrokeShape(shape);
      }} />
    </Layer>
  );
});

export function RoomEditor({ room, onSave, onCancel, onSignedOut }) {
  const { plan, commit, step, canUndo, canRedo } = usePlan(room?.plan ?? emptyPlan);
  const [tool, setTool] = useState(room?.plan?.outline ? 'select' : 'polygon');
  const [name, setName] = useState(room?.name ?? '');
  const [saveError, setSaveError] = useState('');
  const [draft, setDraft] = useState([]);
  const [hover, setHover] = useState(null);
  const [selection, setSelection] = useState(null);
  const [draggedPlan, setDraggedPlan] = useState(null);
  const [message, setMessage] = useState('');
  const [snap, setSnap] = useState(true);
  const [{ width, height }, setViewportSize] = useState({ width: 0, height: 0 });
  const [zoomIndex, setZoomIndex] = useState(zoomLevels.indexOf(1));
  const [tableShape, setTableShape] = useState('round');
  const [tableSettings, setTableSettings] = useState(tableDefaults);
  const board = useRef(null);
  const handleStart = useRef(null);
  const openingGrabOffset = useRef(0);
  const shownPlan = draggedPlan ?? plan;
  const scale = Math.max(Math.min(0.7, width / 960),
    width / planWidth / zoomLevels[0], height / planHeight / zoomLevels[0]);
  const viewScale = scale * zoomLevels[zoomIndex];
  const originX = (width - planWidth * viewScale) / 2;
  const originY = (height - planHeight * viewScale) / 2;
  const outline = shownPlan.outline;
  const edges = outlineEdges(outline);
  const border = useMemo(() => outlinePolygon(plan.outline), [plan.outline]);
  const activeEdge = selection?.kind === 'wall'
    ? shownPlan.walls[selection.index]
    : selection?.kind === 'edge' ? edges[selection.index] : null;
  const activeOpening = selection?.kind === 'opening' ? shownPlan.openings[selection.index] : null;
  const activeTable = selection?.kind === 'table'
    ? plan.tables.find((table) => table.number === selection.index) : null;
  const deleteLabel = activeOpening
    ? openingTypes[activeOpening.kind].deleteLabel
    : selection?.kind === 'wall' ? 'Удалить стену' : '';

  useEffect(() => {
    document.title = 'Добавление зала · Бронирование столов';
    const viewport = board.current;
    const observer = new ResizeObserver(() => {
      setViewportSize({ width: viewport.clientWidth, height: viewport.clientHeight });
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  function resetDraft() {
    setDraft([]);
    setHover(null);
    setMessage('');
  }

  function chooseTool(nextTool) {
    resetDraft();
    setTool(nextTool);
    setSelection(null);
  }

  function select(item) {
    setSelection(item);
    setMessage('');
  }

  function tryCommit(candidate) {
    const error = planError(candidate);
    setMessage(error);
    if (error) return false;
    commit(candidate);
    return true;
  }

  function saveRoom(event) {
    event.preventDefault();
    if (!name.trim()) {
      setSaveError('Введите название зала.');
      return;
    }
    if (draft.length || !plan.outline) {
      setSaveError('Завершите рисование и замкните контур зала.');
      return;
    }
    onSave({ name: name.trim(), plan });
  }

  function finishContour() {
    if (draft.length >= 3 && tryCommit({
      ...plan, outline: { points: draft, bends: draft.map(() => 0) },
    })) {
      chooseTool('select');
    }
  }

  function undoOrRedo(delta) {
    if (draft.length && delta < 0) {
      setDraft(draft.slice(0, -1));
      setMessage('');
      return;
    }
    chooseTool('select');
    step(delta);
  }

  function removeWall() {
    const removed = selection.index;
    const openings = plan.openings
      .filter((opening) => opening.host !== 'wall' || opening.wall !== removed)
      .map((opening) => opening.host === 'wall' && opening.wall > removed
        ? { ...opening, wall: opening.wall - 1 } : opening);
    commit({ ...plan, walls: plan.walls.filter((_, index) => index !== removed), openings });
  }

  function removeSelected() {
    if (selection?.kind === 'wall') {
      removeWall();
    } else if (selection?.kind === 'opening') {
      commit({ ...plan, openings: plan.openings.filter((_, index) => index !== selection.index) });
    } else if (activeTable) {
      commit({ ...plan, tables: plan.tables.filter((table) => table.number !== activeTable.number) });
    } else {
      return;
    }
    select(null);
  }

  function onKeyDown(event) {
    if (event.target.closest('.home-topbar')) return;
    const { key, ctrlKey, metaKey, shiftKey } = event;
    if (event.target instanceof HTMLInputElement && key !== 'Escape') return;
    if ((ctrlKey || metaKey) && (key.toLowerCase() === 'z' || event.code === 'KeyZ')) {
      event.preventDefault();
      undoOrRedo(shiftKey ? 1 : -1);
    } else if (key === 'Escape') {
      chooseTool('select');
    } else if (key === 'Delete' && (deleteLabel || activeTable)) {
      removeSelected();
    } else if (key === 'Enter' && event.target === board.current && tool === 'polygon') {
      finishContour();
    }
  }

  function gridPoint(point) {
    if (!snap) return clampPoint(point);
    return clampPoint({
      x: Math.round(point.x / gridSize) * gridSize,
      y: Math.round(point.y / gridSize) * gridSize,
    });
  }

  function wallPoint(point, skipIndex = -1) {
    const target = snapToPlan(point, border, plan.walls.filter((_, index) => index !== skipIndex), 12 / viewScale);
    return target === point ? gridPoint(point) : target;
  }

  function pointer(event) {
    return event.target.getStage().getRelativePointerPosition();
  }

  function withTable(nextTable) {
    return { ...plan, tables: plan.tables.map((table) => table.number === nextTable.number ? nextTable : table) };
  }

  function changeTableSeats(field, value) {
    const count = Number.isFinite(value) ? Math.min(99, Math.max(0, Math.trunc(value))) : 0;
    if (activeTable) {
      if (activeTable[field] !== count) commit(withTable({ ...activeTable, [field]: count }));
    } else {
      setTableSettings({ ...tableSettings, [field]: count });
    }
  }

  function startDrawing(event) {
    if (event.evt.button > 0 || !event.target.getStage()) return;
    if (tool === 'select') {
      select(null);
      return;
    }
    const point = pointer(event);
    if (!point) return;
    setMessage('');
    if (tool === 'table') {
      const number = Math.max(0, ...plan.tables.map((table) => table.number)) + 1;
      const cornerRadius = tableShape === 'round' ? tableSettings.width / 2 : 0;
      const table = { number, table_id: null, ...tableSettings, ...gridPoint(point), shape: tableShape, cornerRadius };
      if (tryCommit({ ...plan, tables: [...plan.tables, table] })) {
        chooseTool('select');
        select({ kind: 'table', index: number });
      }
      return;
    }
    if (tool === 'polygon') {
      if (draft.length >= 3 && distance(point, draft[0]) <= 13 / viewScale) {
        finishContour();
        return;
      }
      const next = gridPoint(point);
      if (draft.some((vertex) => distance(vertex, next) < 8)) {
        setMessage('Поставьте следующую точку отдельно от существующих.');
        return;
      }
      setDraft([...draft, next]);
      setHover(next);
      return;
    }
    if (tool !== 'wall' || !plan.outline) return;
    const next = wallPoint(point);
    if (!draft.length) {
      if (!withinPolygon(next, border)) {
        setMessage('Укажите начало стены внутри зала или на его контуре.');
        return;
      }
      setDraft([next]);
      setHover(next);
    } else if (tryCommit({ ...plan, walls: [...plan.walls, { start: draft[0], end: next, bend: 0 }] })) {
      chooseTool('select');
      select({ kind: 'wall', index: plan.walls.length });
    }
  }

  function movePointer(event) {
    if (!draft.length) return;
    const point = pointer(event);
    if (point) setHover(tool === 'wall' ? wallPoint(point) : gridPoint(point));
  }

  function withEdgeBend(item, bend) {
    if (item.kind === 'wall') {
      return { ...plan, walls: plan.walls.map((wall, index) =>
        index === item.index ? { ...wall, bend } : wall) };
    }
    return { ...plan, outline: { ...plan.outline,
      bends: plan.outline.bends.map((value, index) => index === item.index ? bend : value) } };
  }

  function clearBend() {
    if (activeEdge?.bend) tryCommit(withEdgeBend(selection, 0));
  }

  function dragHandle(key, point, label, update, options = {}) {
    const radius = Math.max(6, 6.5 / scale);
    return (
      <Circle key={key} name={label} x={point.x} y={point.y} radius={radius}
        fill={options.bend ? '#f0a24c' : '#fff'} stroke={options.bend ? '#875014' : accent}
        strokeWidth={2 / scale} hitStrokeWidth={22 / scale} draggable _useStrictMode
        onPointerDown={(event) => {
          event.cancelBubble = true;
          handleStart.current = point;
        }}
        onDragMove={(event) => setDraggedPlan(update(event.target.position()))}
        onDragEnd={(event) => {
          const candidate = update(event.target.position());
          setDraggedPlan(null);
          if (!tryCommit(candidate) && handleStart.current) event.target.position(handleStart.current);
          handleStart.current = null;
        }}
      />
    );
  }

  function vertexHandle(index) {
    return dragHandle(`vertex-${index}`, outline.points[index], 'Вершина контура', (position) => ({
      ...plan, outline: { ...plan.outline, points: plan.outline.points.map((point, pointIndex) =>
        pointIndex === index ? gridPoint(position) : point) },
    }));
  }

  function wallHandle(endpoint) {
    return dragHandle(endpoint, activeEdge[endpoint], 'Конец внутренней стены', (position) => ({
      ...plan, walls: plan.walls.map((wall, index) => index === selection.index
        ? { ...wall, [endpoint]: wallPoint(position, index) } : wall),
    }));
  }

  function bendMarker() {
    if (!activeEdge) return null;
    const original = selection.kind === 'wall' ? plan.walls[selection.index] : outlineEdges(plan.outline)[selection.index];
    return dragHandle('bend', bendHandle(activeEdge), 'Изгиб стены', (position) => {
      const amount = bendFromPoint(original, clampPoint(position));
      return withEdgeBend(selection, Math.abs(amount) >= 2 ? amount : 0);
    }, { bend: true });
  }

  function placeOpening(edge, item, point) {
    if (!point) return;
    const track = wallTrack(edge);
    const defaultWidth = openingTypes[tool].halfWidth;
    const clampedOffset = Math.max(minOpeningHalfWidth,
      Math.min(track.length - minOpeningHalfWidth, wallOffset(track, point)));
    const center = clampedOffset / track.length;
    const neighbors = openingsOnWall(plan, item.kind, item.index);
    const halfWidth = Math.min(defaultWidth, openingLimit(track.length, center, neighbors));
    if (halfWidth < minOpeningHalfWidth - 0.001) {
      setMessage('Выберите свободный участок стены, чтобы добавить проём.');
      return;
    }
    const opening = { kind: tool, host: item.kind, wall: item.index, center, halfWidth };
    if (tryCommit({ ...plan, openings: [...plan.openings, opening] })) {
      chooseTool('select');
      select({ kind: 'opening', index: plan.openings.length });
    }
  }

  function drawOpening(opening, index) {
    const edge = (opening.host === 'edge' ? edges : shownPlan.walls)[opening.wall];
    const track = wallTrack(edge);
    const points = openingPoints(track, opening);
    const coordinates = points.flatMap(({ x, y }) => [x, y]);

    function moveOpening(event, finished) {
      const original = plan.openings[index];
      const point = pointer(event);
      if (finished) setDraggedPlan(null);
      if (!point) return;
      const offset = wallOffset(track, point) + openingGrabOffset.current;
      const neighbors = openingsOnWall(plan, opening.host, opening.wall, index);
      const center = openingCenterAfterMove(track.length, original, neighbors, offset);
      const candidate = { ...plan, openings: plan.openings.map((item, itemIndex) =>
        itemIndex === index ? { ...item, center } : item) };
      if (!finished) setDraggedPlan(candidate);
      else if (Math.abs(center - original.center) > 0.000001) tryCommit(candidate);
    }

    return (
      <Group key={index} listening={tool === 'select'} draggable={tool === 'select'}
        dragBoundFunc={function () { return this.getAbsolutePosition(); }}
        onPointerDown={(event) => {
          if (event.evt.button > 0) return;
          event.cancelBubble = true;
          const point = pointer(event);
          openingGrabOffset.current = point ? opening.center * track.length - wallOffset(track, point) : 0;
          select({ kind: 'opening', index });
        }}
        onDragMove={(event) => moveOpening(event, false)}
        onDragEnd={(event) => moveOpening(event, true)}>
        {opening.kind === 'door' ? (
          <>
            <Line points={coordinates} stroke="#fff" strokeWidth={6 / scale} hitStrokeWidth={20 / scale} />
            <DoorSymbol opening={opening} track={track} points={points} scale={scale} />
          </>
        ) : (
          <>
            <Line points={coordinates} stroke={black} strokeWidth={(wallWidth + 2.5) / scale}
              lineCap="square" hitStrokeWidth={20 / scale} />
            <Line points={coordinates} stroke="#196a9a" strokeWidth={wallWidth / scale}
              lineCap="square" listening={false} />
          </>
        )}
      </Group>
    );
  }

  function openingHandles() {
    if (!activeOpening) return null;
    const { host, wall, center } = activeOpening;
    const edge = (host === 'edge' ? edges : shownPlan.walls)[wall];
    const track = wallTrack(edge);
    const points = openingPoints(track, activeOpening);
    const limit = openingLimit(track.length, center, openingsOnWall(plan, host, wall, selection.index));
    return [-1, 1].map((side) => dragHandle(
      `opening-${side}`,
      side < 0 ? points[0] : points.at(-1),
      'Ширина проёма',
      (position) => {
        const offset = side * (wallOffset(track, position) - center * track.length);
        const halfWidth = Math.min(limit, Math.max(minOpeningHalfWidth, offset));
        return { ...plan, openings: plan.openings.map((opening, index) =>
          index === selection.index ? { ...opening, halfWidth } : opening) };
      },
    ));
  }

  function selectableEdge(edge, item) {
    const selected = sameSelection(selection, item);
    return (
      <Path key={`${item.kind}-${item.index}`} name={`${item.kind}-${item.index}`} data={edgePath(edge)}
        stroke={selected ? accent : ink} strokeWidth={(wallWidth + (selected ? 1 : 0)) / scale}
        lineCap="round" hitStrokeWidth={18 / scale} listening={tool === 'select' || !!openingTypes[tool]}
        onPointerDown={(event) => {
          if (event.evt.button > 0) return;
          event.cancelBubble = true;
          if (openingTypes[tool]) placeOpening(edge, item, pointer(event));
          else select(item);
        }} />
    );
  }

  const hints = {
    select: 'Выберите стену, дверь или окно на схеме, чтобы изменить их.',
    polygon: 'Нажмите на углы зала по порядку. Замкните контур кнопкой или нажатием на первую точку.',
    door: 'Нажмите на стену в месте, где нужна дверь.',
    window: 'Нажмите на стену в месте, где нужно окно.',
    table: 'Нажмите внутри зала, чтобы поставить стол.',
    wall: draft.length
      ? 'Укажите конец стены. Чтобы изогнуть её, потяните за оранжевый маркер.'
      : 'Укажите начало стены. Концы притягиваются к контуру и существующим стенам.',
  };
  const draftLine = draft.length
    ? [...draft, ...(hover ? [hover] : [])].flatMap(({ x, y }) => [x, y]) : null;

  return (
    <main className="room-editor" onKeyDown={onKeyDown}>
      <SiteHeader onSignedOut={onSignedOut} />
      <div className="room-workspace">
        <div className="room-heading room-heading-form">
          <div>
            <h1>{room ? 'Редактирование зала' : 'Добавление зала'}</h1>
            <p>Нарисуйте контур зала, добавьте стены, двери, окна и столы.</p>
          </div>
          <form className="room-save" onSubmit={saveRoom}>
            <label>Название зала
              <input value={name} required onChange={(event) => { setName(event.target.value); setSaveError(''); }} />
            </label>
            <div className="room-actions">
              <button type="submit" className="room-primary">Сохранить зал</button>
              <button type="button" onClick={onCancel}>К ресторану</button>
            </div>
            {saveError && <p role="alert" className="room-error">{saveError}</p>}
          </form>
        </div>
        <div className="room-layout">
          <aside className="room-sidebar" aria-label="Управление схемой">
            <section aria-label="Инструменты">
              <h2>Инструменты</h2>
              <div className="room-tools">
                {tools.map(({ id, title }) => (
                  <button key={id} type="button" aria-pressed={tool === id}
                    disabled={id === 'polygon' ? !!plan.outline : id !== 'select' && !plan.outline}
                    onClick={() => chooseTool(id)}>
                    {title}
                  </button>
                ))}
              </div>
              <label className="room-snap">
                <input type="checkbox" checked={snap} onChange={(event) => setSnap(event.target.checked)} />
                Привязка к сетке
              </label>
            </section>
            {plan.outline && (
              <section className="room-elements" aria-label="Элементы схемы">
                <h2>Элементы схемы</h2>
                <div className="room-element-list">
                  {edges.map((_, index) => (
                    <button key={index} type="button" aria-pressed={sameSelection(selection, { kind: 'edge', index })}
                      onClick={() => { chooseTool('select'); select({ kind: 'edge', index }); }}>
                      {index + 1}. Внешняя стена
                    </button>
                  ))}
                  {plan.walls.map((_, index) => (
                    <button key={index} type="button" aria-pressed={sameSelection(selection, { kind: 'wall', index })}
                      onClick={() => { chooseTool('select'); select({ kind: 'wall', index }); }}>
                      {index + 1}. Внутренняя стена
                    </button>
                  ))}
                  {plan.openings.map((opening, index) => (
                    <button key={index} type="button" aria-pressed={sameSelection(selection, { kind: 'opening', index })}
                      onClick={() => { chooseTool('select'); select({ kind: 'opening', index }); }}>
                      {index + 1}. {openingTypes[opening.kind].title}
                    </button>
                  ))}
                </div>
              </section>
            )}
          </aside>
          <section className="room-panel" aria-label="Схема зала">
            <div className="room-panel-heading">
              <h2>Схема зала</h2>
              <div className="room-actions">
                <button type="button" onClick={() => undoOrRedo(-1)} disabled={!canUndo && !draft.length}>Отменить</button>
                <button type="button" onClick={() => undoOrRedo(1)} disabled={!canRedo || !!draft.length}>Повторить</button>
                {deleteLabel && <button type="button" onClick={removeSelected}>{deleteLabel}</button>}
                <button type="button" disabled={!plan.outline && !draft.length}
                  onClick={() => { if (plan.outline) commit(emptyPlan); chooseTool('polygon'); }}>Очистить</button>
              </div>
            </div>
            <div className="room-board-frame">
              <div className="room-zoom" role="group" aria-label="Масштаб схемы">
                <button type="button" aria-label="Уменьшить масштаб" disabled={zoomIndex === 0}
                  onClick={() => setZoomIndex(zoomIndex - 1)}>−</button>
                <button type="button" aria-label="Увеличить масштаб" disabled={zoomIndex === zoomLevels.length - 1}
                  onClick={() => setZoomIndex(zoomIndex + 1)}>+</button>
              </div>
              <div ref={board} tabIndex={0} role="region" aria-label="Поле рисования"
                aria-describedby="room-hint" className={`room-board ${tool !== 'select' ? 'room-drawing' : ''}`}>
                {width > 0 && height > 0 && (
                  <Stage width={width} height={height}
                    x={originX} y={originY} scaleX={viewScale} scaleY={viewScale}
                    onPointerDown={startDrawing} onPointerMove={movePointer}>
                    <Layer>
                      {!!edges.length && (
                        <Path data={`${moveTo(edges[0].start)} ${edges.map(edgeCommand).join(' ')} Z`}
                          fill="#dff3ef" listening={false} />
                      )}
                      {edges.map((edge, index) => selectableEdge(edge, { kind: 'edge', index }))}
                      {shownPlan.walls.map((wall, index) => selectableEdge(wall, { kind: 'wall', index }))}
                      {shownPlan.openings.map(drawOpening)}
                      {shownPlan.tables.map((table) => (
                        <TableGraphic key={table.number} table={table} scale={viewScale} snapCenter={snap ? gridPoint : null}
                          interactive={tool === 'select'} selected={activeTable?.number === table.number}
                          onSelect={() => select({ kind: 'table', index: table.number })}
                          onPreview={(next) => setDraggedPlan(withTable(next))}
                          onCommit={(next) => {
                            setDraggedPlan(null);
                            tryCommit(withTable(next));
                          }} />
                      ))}
                      {draftLine && (
                        <Line points={draftLine} stroke={accent} strokeWidth={2 / scale}
                          dash={[6 / scale, 4 / scale]} listening={false} />
                      )}
                      {draft.map(({ x, y }, index) => (
                        <Circle key={index} x={x} y={y} radius={(index === 0 ? 6 : 4) / scale}
                          fill={index === 0 ? accent : '#fff'} stroke={accent} strokeWidth={2 / scale} listening={false} />
                      ))}
                      {tool === 'select' && (
                        <Fragment>
                          {openingHandles()}
                          {activeEdge && selection.kind === 'edge' && (
                            <Fragment>
                              {vertexHandle(selection.index)}
                              {vertexHandle((selection.index + 1) % outline.points.length)}
                            </Fragment>
                          )}
                          {activeEdge && selection.kind === 'wall' && (
                            <Fragment>{wallHandle('start')}{wallHandle('end')}</Fragment>
                          )}
                          {bendMarker()}
                        </Fragment>
                      )}
                    </Layer>
                    <GridDots width={width} height={height} scale={viewScale} originX={originX} originY={originY} />
                  </Stage>
                )}
              </div>
            </div>
            <div className="room-feedback">
              <p id="room-hint">{activeTable
                ? 'Тяните за стол для перемещения. Круглый маркер поворачивает, квадратный меняет размер, стрелки растягивают по одной оси.'
                : activeOpening
                ? 'Перетащите проём вдоль стены. Белые маркеры меняют ширину.'
                : activeEdge
                ? 'Белые маркеры перемещают концы стены. Оранжевый меняет изгиб.'
                : hints[tool]}</p>
              {message && <p className="room-error" role="status">{message}</p>}
              <div className="room-actions">
                {tool === 'polygon' && draft.length > 0 && (
                  <button type="button" className="room-primary" disabled={draft.length < 3} onClick={finishContour}>
                    Замкнуть контур
                  </button>
                )}
                {draft.length > 0 && <button type="button" onClick={resetDraft}>Отменить рисование</button>}
                {!!activeEdge?.bend && (
                  <button type="button" onClick={clearBend}>Выпрямить стену</button>
                )}
              </div>
            </div>
          </section>
          <TablesPanel tables={plan.tables} outline={plan.outline} shape={tool === 'table' ? tableShape : null}
            settings={tableSettings} activeTable={activeTable}
            onShape={(shape) => {
              setTableShape(shape);
              chooseTool('table');
            }}
            onSettings={changeTableSeats}
            onSelect={(number) => {
              chooseTool('select');
              select({ kind: 'table', index: number });
            }}
            onDelete={removeSelected} />
        </div>
        <p className="room-note">Сохранённая схема попадёт в черновик ресторана.</p>
      </div>
    </main>
  );
}
