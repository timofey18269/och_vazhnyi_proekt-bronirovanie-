import React, { useEffect, useRef, useState } from 'react';
import { Group, Layer, Line, Path, Rect, Stage } from 'react-konva';
import { DoorSymbol } from './RoomEditor.jsx';
import { edgeCommand, outlineEdges, outlinePolygon, openingPoints, wallTrack } from './room-geometry.js';

const wallColor = '#183b39';
const moveTo = ({ x, y }) => `M ${x} ${y}`;
const edgePath = (edge) => `${moveTo(edge.start)} ${edgeCommand(edge)}`;

function PlanOpening({ opening, edge, scale }) {
  const track = wallTrack(edge);
  const points = openingPoints(track, opening);
  const coordinates = points.flatMap(({ x, y }) => [x, y]);
  return opening.kind === 'door' ? (
    <>
      <Line points={coordinates} stroke="#fff" strokeWidth={6 / scale} />
      <DoorSymbol opening={opening} track={track} points={points} scale={scale} />
    </>
  ) : (
    <>
      <Line points={coordinates} stroke="#161616" strokeWidth={5.5 / scale} lineCap="square" />
      <Line points={coordinates} stroke="#196a9a" strokeWidth={3 / scale} lineCap="square" />
    </>
  );
}

export function GuestRoomPlan({ room, selected, onSelect, disabled }) {
  const container = useRef(null);
  const [width, setWidth] = useState(0);
  const outline = Array.isArray(room.plan.outline?.points) && Array.isArray(room.plan.outline?.bends)
    ? room.plan.outline : null;
  const polygon = outlinePolygon(outline);
  const hasOutline = polygon.length >= 3;

  useEffect(() => {
    if (!container.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [hasOutline]);

  if (!hasOutline) return <p className="home-status">У этого зала пока нет схемы.</p>;

  const edges = outlineEdges(outline);
  const { walls = [], openings = [], tables = [] } = room.plan;
  const active = new Map(room.tables.map((table) => [table.id, table]));
  const minX = Math.min(...polygon.map((point) => point.x));
  const maxX = Math.max(...polygon.map((point) => point.x));
  const minY = Math.min(...polygon.map((point) => point.y));
  const maxY = Math.max(...polygon.map((point) => point.y));
  const height = Math.round(Math.max(230, Math.min(570, width * 0.7)));
  const scale = Math.min((width - 36) / Math.max(1, maxX - minX), (height - 36) / Math.max(1, maxY - minY));
  const x = (width - (minX + maxX) * scale) / 2;
  const y = (height - (minY + maxY) * scale) / 2;
  const path = `${moveTo(edges[0].start)} ${edges.map(edgeCommand).join(' ')} Z`;
  const hasTables = tables.some((table) => active.has(table.table_id));

  return (
    <>
      <div className="visit-plan" ref={container} style={{ height }} aria-label={`Схема зала «${room.name}»`}>
        {scale > 0 && <>
          <div aria-hidden="true">
            <Stage width={width} height={height} x={x} y={y} scaleX={scale} scaleY={scale} listening={false}>
              <Layer listening={false}>
                <Path data={path} stroke={wallColor} fill="#dff3ef" strokeWidth={3 / scale} />
                {walls.map((wall, index) => <Path key={index} data={edgePath(wall)}
                  stroke={wallColor} strokeWidth={3 / scale} lineCap="round" />)}
                {openings.map((opening, index) => {
                  const edge = (opening.host === 'edge' ? edges : walls)[opening.wall];
                  return edge && <PlanOpening key={index} opening={opening} edge={edge} scale={scale} />;
                })}
                {tables.filter((table) => !active.has(table.table_id)).map((table) => (
                  <Group key={table.number} x={table.x} y={table.y} rotation={table.angle}>
                    <Rect x={-table.width / 2} y={-table.height / 2} width={table.width} height={table.height}
                      cornerRadius={table.cornerRadius} fill="#d4dbda" stroke="#6f7d79" strokeWidth={1 / scale} />
                  </Group>
                ))}
              </Layer>
            </Stage>
          </div>
          {tables.map((geometry) => {
            const table = active.get(geometry.table_id);
            if (!table) return null;
            return (
              <button type="button" className="visit-table" key={table.id} disabled={disabled}
                aria-label={`Стол №${table.number}, до ${table.maxGuests} гостей`}
                title={`Стол №${table.number} · до ${table.maxGuests} гостей`}
                aria-pressed={selected === table.id} onClick={() => onSelect(table)} style={{
                  left: x + geometry.x * scale, top: y + geometry.y * scale,
                  width: geometry.width * scale, height: geometry.height * scale,
                  borderRadius: geometry.cornerRadius * scale,
                  transform: `translate(-50%, -50%) rotate(${geometry.angle}deg)`,
                }}>
                <span style={{ transform: `rotate(${-geometry.angle}deg)` }}>{table.number}</span>
              </button>
            );
          })}
        </>}
      </div>
      {!hasTables && <p className="home-status">В этом зале нет столов для бронирования.</p>}
    </>
  );
}
