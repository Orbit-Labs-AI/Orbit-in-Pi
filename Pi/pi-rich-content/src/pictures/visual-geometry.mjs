function validViewport(widthPx, heightPx) {
  return (
    Number.isInteger(widthPx) &&
    Number.isInteger(heightPx) &&
    widthPx >= 1 &&
    heightPx >= 1 &&
    widthPx <= 4096 &&
    heightPx <= 4096 &&
    widthPx * heightPx <= 4_000_000
  );
}

function offset(scaled, viewport, center) {
  return scaled <= viewport
    ? (viewport - scaled) / 2
    : Math.max(viewport - scaled, Math.min(0, viewport / 2 - center * scaled));
}

function shownCenter(scaled, viewport, position) {
  return scaled <= viewport ? 0.5 : (viewport / 2 - position) / scaled;
}

// Camera coordinates are normalized to the complete source, never a cropped thumbnail.
export function cameraGeometry(naturalWidth, naturalHeight, widthPx, heightPx, zoom = 1, centerX = 0.5, centerY = 0.5) {
  if (
    ![naturalWidth, naturalHeight, widthPx, heightPx, zoom, centerX, centerY].every(Number.isFinite) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0 ||
    naturalWidth > 10_000_000 ||
    naturalHeight > 10_000_000 ||
    !validViewport(widthPx, heightPx)
  )
    throw new Error("Invalid visual viewport.");
  const clamped = Math.max(0.25, Math.min(4096, zoom));
  const fit = Math.min(widthPx / naturalWidth, heightPx / naturalHeight),
    scale = fit * clamped;
  const w = naturalWidth * scale,
    h = naturalHeight * scale;
  const x = offset(w, widthPx, centerX),
    y = offset(h, heightPx, centerY);
  return {
    naturalWidth,
    naturalHeight,
    widthPx,
    heightPx,
    fit,
    scale,
    zoom: clamped,
    x,
    y,
    centerX: shownCenter(w, widthPx, x),
    centerY: shownCenter(h, heightPx, y),
  };
}

/** The pixels for an area of cells: the cells keep their proportions, also where both axes have to fit a fixed budget. */
export function visualViewport(columns, rows, cellWidth, cellHeight) {
  if (
    ![columns, rows, cellWidth, cellHeight].every(Number.isFinite) ||
    columns < 1 ||
    rows < 1 ||
    cellWidth < 1 ||
    cellHeight < 1
  )
    throw new Error("Invalid visual cells.");
  columns = Math.floor(columns);
  rows = Math.floor(rows);
  const width = columns * Math.min(256, cellWidth),
    height = rows * Math.min(256, cellHeight);
  const density = Math.min(1, 4096 / width, 4096 / height, Math.sqrt(4_000_000 / (width * height)));
  return {
    columns,
    rows,
    widthPx: Math.max(1, Math.floor(width * density)),
    heightPx: Math.max(1, Math.floor(height * density)),
  };
}
