import React, { useRef } from 'react';
import { Circle, Group, Line, Rect } from 'react-konva';

export const tableShapes = { round: 'Круглый', square: 'Квадратный' };
export const tableDefaults = { width: 80, height: 80, angle: 0, chairs: 4, sofa: 0 };
const minSize = 24;
const tableFill = '#e2e4e7';
const ink = '#171717';

function stagePoint(event) {
  return event.target.getStage().getRelativePointerPosition();
}

function localDelta(start, end, angle) {
  const radians = angle * Math.PI / 180;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  return { x: Math.cos(radians) * dx + Math.sin(radians) * dy,
    y: Math.cos(radians) * dy - Math.sin(radians) * dx };
}

function keepPosition() {
  return this.getAbsolutePosition();
}

export function TableGraphic({ table, selected, interactive, scale, snapCenter, onSelect, onPreview, onCommit }) {
  const gesture = useRef(null);
  const size = Math.min(table.width, table.height);
  const handleRadius = Math.min(5 / scale, size / 7);
  const arm = Math.min(23 / scale, size * 0.4);
  const arrowStroke = Math.min(2 / scale, arm / 4);
  const active = selected && interactive;

  function manipulate(event, finish) {
    const action = gesture.current;
    const point = stagePoint(event);
    if (!action || !point) return;
    const next = action.transform(action.table, action.point, point);
    if (finish) {
      gesture.current = null;
      onCommit(next);
    } else {
      onPreview(next);
    }
  }

  function control(transform) {
    return {
      draggable: true,
      dragBoundFunc: keepPosition,
      onPointerDown: (event) => {
        event.cancelBubble = true;
        const point = stagePoint(event);
        if (point) gesture.current = { point, table, transform };
      },
      onDragMove: (event) => manipulate(event, false),
      onDragEnd: (event) => manipulate(event, true),
    };
  }

  function stretch(axis) {
    return control((original, start, end) => {
      const delta = localDelta(start, end, original.angle);
      const field = axis === 'x' ? 'width' : 'height';
      const change = axis === 'x' ? delta.x : -delta.y;
      const minimum = Math.max(minSize, 2 * original.cornerRadius);
      return { ...original, [field]: Math.max(minimum, original[field] + 2 * change) };
    });
  }

  const resize = control((original, start, end) => {
    const { width, height } = original;
    const delta = localDelta(start, end, original.angle);
    const factor = Math.max(minSize / Math.min(width, height),
      1 + 2 * (delta.x * width - delta.y * height) / (width * width + height * height));
    return { ...original, width: width * factor, height: height * factor,
      cornerRadius: original.cornerRadius * factor };
  });

  const rotate = control((original, start, end) => {
    const heading = (point) => Math.atan2(point.y - original.y, point.x - original.x);
    const angle = original.angle + (heading(end) - heading(start)) * 180 / Math.PI;
    return { ...original, angle: angle % 360 };
  });
  const move = control((original, start, end) => {
    const center = { x: original.x + end.x - start.x, y: original.y + end.y - start.y };
    return { ...original, ...(snapCenter ? snapCenter(center) : center) };
  });

  const rotationY = -table.height / 2 - 22 / scale;
  const resizeIcon = handleRadius * 2.6;
  const arrowHead = arm * 0.3;
  return (
    <Group x={table.x} y={table.y} rotation={table.angle} listening={interactive}>
      <Rect x={-table.width / 2} y={-table.height / 2} width={table.width} height={table.height}
        cornerRadius={table.cornerRadius}
        fill={tableFill} stroke={ink} strokeWidth={(active ? 2 : 1) / scale}
        {...move}
        onPointerDown={(event) => {
          if (event.evt.button > 0) return;
          move.onPointerDown(event);
          onSelect();
        }} />
      {active && <>
        <Line points={[0, -table.height / 2, 0, rotationY]} stroke={ink}
          strokeWidth={1.5 / scale} listening={false} />
        <Circle x={0} y={rotationY} radius={handleRadius} fill="#fff" stroke={ink}
          strokeWidth={2 / scale} hitStrokeWidth={14 / scale} {...rotate} />
        <Group x={table.width / 2 + resizeIcon + 7 / scale}
          y={-table.height / 2 - resizeIcon - 7 / scale} {...resize}>
          <Line points={[-resizeIcon, 0, 0, 0, 0, resizeIcon]} stroke={ink}
            strokeWidth={2 / scale} hitStrokeWidth={14 / scale} />
          <Rect x={-resizeIcon} y={resizeIcon * 0.55} width={resizeIcon * 0.45} height={resizeIcon * 0.45}
            fill={tableFill} stroke={ink} strokeWidth={1.5 / scale} hitStrokeWidth={10 / scale} />
        </Group>
        <Line points={[0, 0, arm, 0, arm - arrowHead, -arrowHead, arm, 0, arm - arrowHead, arrowHead]}
          stroke={ink} strokeWidth={arrowStroke} hitStrokeWidth={Math.min(12 / scale, arm)}
          {...stretch('x')} />
        <Line points={[0, 0, 0, -arm, -arrowHead, -arm + arrowHead, 0, -arm, arrowHead, -arm + arrowHead]}
          stroke={ink} strokeWidth={arrowStroke} hitStrokeWidth={Math.min(12 / scale, arm)}
          {...stretch('y')} />
      </>}
    </Group>
  );
}

export function TablesPanel({ tables, outline, shape, settings, activeTable, onShape, onSettings, onSelect, onDelete }) {
  const parameters = activeTable ?? (shape ? settings : null);
  return (
    <aside className="room-sidebar room-tables" aria-label="Столы">
      <h2>Столы</h2>
      {parameters && (
        <section className="room-table-parameters" aria-label="Параметры стола">
          <h3>{activeTable ? `Стол №${activeTable.number}` : 'Новый стол'}</h3>
          <p>Всего мест <strong>{parameters.chairs + parameters.sofa}</strong></p>
          <label>Стулья
            <input type="number" min="0" max="99" value={parameters.chairs}
              onChange={(event) => onSettings('chairs', event.target.valueAsNumber)} />
          </label>
          <label>Места на диване
            <input type="number" min="0" max="99" value={parameters.sofa}
              onChange={(event) => onSettings('sofa', event.target.valueAsNumber)} />
          </label>
          {activeTable && <button type="button" onClick={onDelete}>Удалить стол</button>}
        </section>
      )}
      <div className="room-tools">
        {Object.entries(tableShapes).map(([key, title]) => (
          <button key={key} type="button" disabled={!outline} aria-pressed={shape === key}
            onClick={() => onShape(key)}>{title}</button>
        ))}
      </div>
      <section className="room-elements" aria-label="Список столов">
        <h3>Список столов</h3>
        <div className="room-element-list">
          {tables.map((table) => (
            <button key={table.number} type="button" aria-pressed={activeTable?.number === table.number}
              onClick={() => onSelect(table.number)}>
              Стол №{table.number} · мест {table.chairs + table.sofa}
            </button>
          ))}
          {!tables.length && <p>Столов пока нет</p>}
        </div>
      </section>
    </aside>
  );
}
