export const planWidth = 5200;
export const planHeight = 3600;
export const gridSize = 20;

export function distance(first, second) {
  return Math.hypot(first.x - second.x, first.y - second.y);
}

export function clampPoint(point) {
  return {
    x: Math.min(planWidth - 10, Math.max(10, point.x)),
    y: Math.min(planHeight - 10, Math.max(10, point.y)),
  };
}

export function outlineEdges(outline) {
  if (!outline) return [];
  return outline.points.map((start, index) => ({
    start,
    end: outline.points[(index + 1) % outline.points.length],
    bend: outline.bends[index],
  }));
}

function midpoint({ start, end }) {
  return { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
}

function normal({ start, end }) {
  const length = distance(start, end) || 1;
  return { x: (start.y - end.y) / length, y: (end.x - start.x) / length };
}

export function bendHandle(edge, multiplier = 1) {
  const center = midpoint(edge);
  const perpendicular = normal(edge);
  return {
    x: center.x + perpendicular.x * edge.bend * multiplier,
    y: center.y + perpendicular.y * edge.bend * multiplier,
  };
}

export function bendFromPoint(edge, point) {
  const center = midpoint(edge);
  const perpendicular = normal(edge);
  return (point.x - center.x) * perpendicular.x + (point.y - center.y) * perpendicular.y;
}

export function edgeCommand(edge) {
  const { end, bend } = edge;
  if (!bend) return `L ${end.x} ${end.y}`;
  const control = bendHandle(edge, 2);
  return `Q ${control.x} ${control.y} ${end.x} ${end.y}`;
}

function flattenEdge(edge) {
  const { start, end, bend } = edge;
  if (!bend) return [start, end];
  const control = bendHandle(edge, 2);
  const steps = Math.max(8, Math.ceil(Math.sqrt(Math.abs(bend) * 2)));
  return Array.from({ length: steps + 1 }, (_, index) => {
    const t = index / steps;
    const u = 1 - t;
    return {
      x: u * u * start.x + 2 * u * t * control.x + t * t * end.x,
      y: u * u * start.y + 2 * u * t * control.y + t * t * end.y,
    };
  });
}

export function outlinePolygon(outline) {
  return outlineEdges(outline).flatMap((edge) => flattenEdge(edge).slice(0, -1));
}

export function projectPoint(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (!lengthSquared) return start;
  const fraction = ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared;
  const t = Math.max(0, Math.min(1, fraction));
  return { x: start.x + t * dx, y: start.y + t * dy };
}

export const minOpeningHalfWidth = 8;
const openingGap = 4;

export function wallTrack(edge) {
  let length = 0;
  const samples = flattenEdge(edge).map((point, index, points) => {
    if (index > 0) length += distance(points[index - 1], point);
    return { point, offset: length };
  });
  return { samples, length };
}

export function wallOffset({ samples }, point) {
  let closest = Infinity;
  let offset = 0;
  samples.slice(1).forEach(({ point: end }, index) => {
    const start = samples[index];
    const projected = projectPoint(point, start.point, end);
    const separation = distance(point, projected);
    if (separation < closest) {
      closest = separation;
      offset = start.offset + distance(start.point, projected);
    }
  });
  return offset;
}

function trackPoint({ samples }, offset) {
  const index = samples.findIndex((sample) => sample.offset > offset);
  if (index < 0) return samples.at(-1).point;
  if (index === 0) return samples[0].point;
  const start = samples[index - 1];
  const end = samples[index];
  const t = (offset - start.offset) / (end.offset - start.offset);
  return {
    x: start.point.x + t * (end.point.x - start.point.x),
    y: start.point.y + t * (end.point.y - start.point.y),
  };
}

export function openingPoints(track, opening) {
  const middle = opening.center * track.length;
  const start = middle - opening.halfWidth;
  const end = middle + opening.halfWidth;
  return [
    trackPoint(track, start),
    ...track.samples.filter(({ offset }) => offset > start && offset < end).map(({ point }) => point),
    trackPoint(track, end),
  ];
}

export function openingLimit(length, center, neighbors) {
  const middle = length * center;
  const boundary = Math.min(middle, length - middle);
  return neighbors.reduce((limit, opening) =>
    Math.min(limit, Math.abs(middle - length * opening.center) - opening.halfWidth - openingGap), boundary);
}

export function openingCenterAfterMove(length, opening, neighbors, offset) {
  let min = opening.halfWidth;
  let max = length - opening.halfWidth;
  for (const neighbor of neighbors) {
    const spacing = opening.halfWidth + neighbor.halfWidth + openingGap;
    const center = neighbor.center * length;
    if (neighbor.center < opening.center) min = Math.max(min, center + spacing);
    else max = Math.min(max, center - spacing);
  }
  return Math.min(max, Math.max(min, offset)) / length;
}

export function openingsOnWall(plan, host, wall, except = -1) {
  return plan.openings.filter((opening, index) =>
    index !== except && opening.host === host && opening.wall === wall);
}

export function snapToPlan(point, border, walls, threshold) {
  let closest = point;
  let bestDistance = threshold;
  function consider(candidate) {
    const separation = distance(point, candidate);
    if (separation < bestDistance) {
      closest = candidate;
      bestDistance = separation;
    }
  }

  border.forEach((start, index) => {
    consider(projectPoint(point, start, border[(index + 1) % border.length]));
  });
  for (const wall of walls) {
    const points = flattenEdge(wall);
    points.slice(1).forEach((end, index) => consider(projectPoint(point, points[index], end)));
  }
  return closest;
}

export function withinPolygon(point, polygon) {
  let inside = false;
  for (let index = 0; index < polygon.length; index++) {
    const start = polygon[index];
    const end = polygon[(index + 1) % polygon.length];
    if (distance(point, projectPoint(point, start, end)) < 0.75) return true;
    if ((start.y > point.y) !== (end.y > point.y)
      && point.x < start.x + (end.x - start.x) * (point.y - start.y) / (end.y - start.y)) {
      inside = !inside;
    }
  }
  return inside;
}

function intersectionFraction(a, b, c, d) {
  const x1 = b.x - a.x;
  const y1 = b.y - a.y;
  const x2 = d.x - c.x;
  const y2 = d.y - c.y;
  const cross = x1 * y2 - y1 * x2;
  if (Math.abs(cross) < 0.000001) return null;
  const dx = c.x - a.x;
  const dy = c.y - a.y;
  const t = (dx * y2 - dy * x2) / cross;
  const u = (dx * y1 - dy * x1) / cross;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

function validOutline(polygon) {
  let twiceArea = 0;
  for (let index = 0; index < polygon.length; index++) {
    const start = polygon[index];
    const end = polygon[(index + 1) % polygon.length];
    if (distance(start, clampPoint(start)) > 0.001 || distance(start, end) < 0.001) return false;
    twiceArea += start.x * end.y - start.y * end.x;
    for (let other = index + 2; other < polygon.length; other++) {
      if (index === 0 && other === polygon.length - 1) continue;
      const next = polygon[other];
      const nextEnd = polygon[(other + 1) % polygon.length];
      if (intersectionFraction(start, end, next, nextEnd) !== null
        || distance(next, projectPoint(next, start, end)) < 0.000001
        || distance(start, projectPoint(start, next, nextEnd)) < 0.000001) return false;
    }
  }
  return Math.abs(twiceArea) >= 200;
}

export function wallFits(wall, polygon) {
  if (distance(wall.start, wall.end) < 8) return false;
  const points = flattenEdge(wall);
  return points.every((point) => withinPolygon(point, polygon))
    && points.slice(1).every((end, index) => segmentFits(points[index], end, polygon));
}

function segmentFits(start, end, polygon) {
  const cuts = [0, 1];
  polygon.forEach((from, edgeIndex) => {
    const to = polygon[(edgeIndex + 1) % polygon.length];
    const t = intersectionFraction(start, end, from, to);
    if (t !== null) cuts.push(t);
  });
  cuts.sort((first, second) => first - second);
  return cuts.slice(1).every((cut, cutIndex) => {
    const t = (cuts[cutIndex] + cut) / 2;
    return withinPolygon({
      x: start.x + (end.x - start.x) * t,
      y: start.y + (end.y - start.y) * t,
    }, polygon);
  });
}

function tableFits(table, polygon) {
  const halfWidth = table.width / 2;
  const halfHeight = table.height / 2;
  const radius = table.cornerRadius;
  const corners = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
  const angle = table.angle * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const points = corners.flatMap(([sideX, sideY], index) => {
    const samples = radius ? 7 : 1;
    return Array.from({ length: samples }, (_, step) => {
      const arc = (index + step / 6) * Math.PI / 2;
      const x = sideX * (halfWidth - radius) + radius * Math.cos(arc);
      const y = sideY * (halfHeight - radius) + radius * Math.sin(arc);
      return { x: table.x + cos * x - sin * y, y: table.y + sin * x + cos * y };
    });
  });
  return points.every((point, index) => withinPolygon(point, polygon)
    && segmentFits(point, points[(index + 1) % points.length], polygon));
}

export function planError(plan) {
  if (!plan.outline) return '';
  const polygon = outlinePolygon(plan.outline);
  if (!validOutline(polygon)) return 'Контур должен быть внутри поля и не должен пересекать сам себя.';
  if (plan.walls.some((wall) => !wallFits(wall, polygon))) {
    return 'Внутренняя стена должна целиком находиться в пределах зала и иметь длину.';
  }
  if (plan.tables.some((table) => !tableFits(table, polygon))) {
    return 'Стол должен целиком находиться в пределах зала.';
  }
  const edges = outlineEdges(plan.outline);
  for (const [index, opening] of plan.openings.entries()) {
    const wall = (opening.host === 'edge' ? edges : plan.walls)[opening.wall];
    const neighbors = openingsOnWall(plan, opening.host, opening.wall, index);
    if (!wall || opening.halfWidth > openingLimit(wallTrack(wall).length, opening.center, neighbors) + 0.001) {
      return 'На стене недостаточно места для дверей и окон.';
    }
  }
  return '';
}
