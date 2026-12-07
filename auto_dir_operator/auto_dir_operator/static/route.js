export function appendRouteSample(route, odometry, timestamp) {
  if (!odometry?.available) return route;
  const point = {
    x: Number(odometry.x_m),
    y: Number(odometry.y_m),
    yaw: Number(odometry.yaw_rad),
    t: timestamp,
    distanceM: 0,
  };
  if (![point.x, point.y, point.yaw].every(Number.isFinite)) return route;

  const previous = route.at(-1);
  if (previous && timestamp - previous.t < 500) return route;
  if (previous) {
    point.distanceM =
      previous.distanceM + Math.hypot(point.x - previous.x, point.y - previous.y);
  }
  return [...route, point];
}

export function routeDistance(route) {
  return route.at(-1)?.distanceM ?? 0;
}

export function formatDistance(distanceM) {
  return `${Number(distanceM || 0).toFixed(1)} m`;
}

export function renderRoute(svg, route, observations = []) {
  const namespace = "http://www.w3.org/2000/svg";
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  if (!route.length) return false;

  const width = 640;
  const height = 220;
  const padding = 30;
  const xs = route.map((point) => point.x);
  const ys = route.map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const scale = Math.min(
    (width - padding * 2) / Math.max(maxX - minX, 0.2),
    (height - padding * 2) / Math.max(maxY - minY, 0.2),
    70,
  );
  const screenPoint = (point) => ({
    x: width / 2 + (point.x - (minX + maxX) / 2) * scale,
    y: height / 2 - (point.y - (minY + maxY) / 2) * scale,
  });
  const polyline = document.createElementNS(namespace, "polyline");
  polyline.setAttribute(
    "points",
    route.map((point) => {
      const screen = screenPoint(point);
      return `${screen.x.toFixed(1)},${screen.y.toFixed(1)}`;
    }).join(" "),
  );
  polyline.setAttribute("class", "route-line");
  svg.append(polyline);

  const start = screenPoint(route[0]);
  const end = screenPoint(route.at(-1));
  for (const [point, className] of [[start, "route-start"], [end, "route-rover"]]) {
    const marker = document.createElementNS(namespace, "circle");
    marker.setAttribute("cx", point.x.toFixed(1));
    marker.setAttribute("cy", point.y.toFixed(1));
    marker.setAttribute("r", "7");
    marker.setAttribute("class", className);
    svg.append(marker);
  }

  for (const observation of observations) {
    if (!Number.isFinite(observation.x_m) || !Number.isFinite(observation.y_m)) continue;
    const markerPosition = screenPoint({ x: observation.x_m, y: observation.y_m });
    const marker = document.createElementNS(namespace, "circle");
    marker.setAttribute("cx", markerPosition.x.toFixed(1));
    marker.setAttribute("cy", markerPosition.y.toFixed(1));
    marker.setAttribute("r", "5");
    marker.setAttribute("class", `route-observation severity-${observation.severity}`);
    marker.setAttribute("aria-label", `${observation.severity} observation`);
    svg.append(marker);
  }
  return true;
}
