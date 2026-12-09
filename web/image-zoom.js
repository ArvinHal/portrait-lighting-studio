const center = {x: .5, y: .5};

export function setupImageZoom(panel) {
  const panes = [...panel.querySelectorAll('[data-zoom-pane]')];
  const surfaces = panes.map(pane => pane.querySelector('.zoom-surface'));
  const slider = panel.querySelector('[data-zoom-range]');
  const value = panel.querySelector('[data-zoom-value]');
  const smaller = panel.querySelector('[data-zoom-step="-1"]');
  const larger = panel.querySelector('[data-zoom-step="1"]');
  const fit = panel.querySelector('[data-zoom-fit]');
  const expand = panel.querySelector('[data-zoom-expand]');
  const layout = panel.querySelector('[data-zoom-layout]');
  const min = Number(slider.min);
  const max = Number(slider.max);
  const step = Number(slider.step);
  let size = {width: 0, height: 0};
  let lastPosition = center;

  function position(surface) {
    return {
      x: surface.scrollWidth ? (surface.scrollLeft + surface.clientWidth / 2) / surface.scrollWidth : .5,
      y: surface.scrollHeight ? (surface.scrollTop + surface.clientHeight / 2) / surface.scrollHeight : .5,
    };
  }

  function move(surface, point) {
    const left = Math.max(0, Math.min(surface.scrollWidth - surface.clientWidth,
      Math.round(surface.scrollWidth * point.x - surface.clientWidth / 2)));
    const top = Math.max(0, Math.min(surface.scrollHeight - surface.clientHeight,
      Math.round(surface.scrollHeight * point.y - surface.clientHeight / 2)));
    if (Math.abs(surface.scrollLeft - left) > 1) surface.scrollLeft = left;
    if (Math.abs(surface.scrollTop - top) > 1) surface.scrollTop = top;
  }

  function currentPosition() {
    const visible = surfaces.find(surface => surface.clientWidth > 0);
    return visible ? position(visible) : lastPosition;
  }

  function update(point) {
    lastPosition = point;
    const percent = Number(slider.value);
    const loaded = size.width > 0 && size.height > 0;
    value.value = percent + '%';
    slider.setAttribute('aria-valuetext', percent + '%，以适应窗口为基准');
    slider.disabled = fit.disabled = expand.disabled = !loaded;
    smaller.disabled = !loaded || percent <= min;
    larger.disabled = !loaded || percent >= max;

    for (const surface of surfaces) {
      if (!loaded || !surface.clientWidth) continue;
      const scale = Math.min(surface.clientWidth / size.width, surface.clientHeight / size.height) * percent / 100;
      const image = surface.querySelector('[data-zoom-media]');
      image.style.width = Math.max(1, Math.floor(size.width * scale)) + 'px';
      image.style.height = Math.max(1, Math.floor(size.height * scale)) + 'px';
      const canPan = surface.scrollWidth > surface.clientWidth || surface.scrollHeight > surface.clientHeight;
      surface.classList.toggle('can-pan', canPan);
      move(surface, point);
    }
  }

  function zoomTo(percent) {
    const point = currentPosition();
    slider.value = Math.min(max, Math.max(min, percent));
    update(point);
  }

  slider.addEventListener('input', () => update(currentPosition()));
  smaller.addEventListener('click', () => zoomTo(Number(slider.value) - step));
  larger.addEventListener('click', () => zoomTo(Number(slider.value) + step));
  fit.addEventListener('click', () => zoomTo(100));

  layout?.addEventListener('change', () => {
    const point = currentPosition();
    for (const pane of panes) pane.hidden = layout.value !== 'both' && pane.dataset.zoomPane !== layout.value;
    panel.classList.toggle('one-pane', layout.value !== 'both');
    update(point);
  });

  const observer = new ResizeObserver(() => update(currentPosition()));
  for (const surface of surfaces) {
    observer.observe(surface);
    surface.addEventListener('scroll', () => {
      const point = position(surface);
      lastPosition = point;
      for (const peer of surfaces) {
        if (peer !== surface && peer.clientWidth) move(peer, point);
      }
    });
    setupDrag(surface);
  }

  return {
    setImageSize(width, height, {reset = false} = {}) {
      size = {width, height};
      panel.classList.toggle('zoom-loaded', width > 0 && height > 0);
      if (reset) slider.value = 100;
      update(center);
    },
    relayout(change) {
      const point = currentPosition();
      change();
      update(point);
    },
  };
}

function setupDrag(surface) {
  let drag;
  surface.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'mouse' || event.button !== 0 || !surface.classList.contains('can-pan')) return;
    if (event.target === surface) return;
    drag = {
      x: event.clientX, y: event.clientY,
      left: surface.scrollLeft, top: surface.scrollTop,
    };
    surface.classList.add('dragging');
    surface.setPointerCapture(event.pointerId);
  });
  surface.addEventListener('pointermove', event => {
    if (!drag) return;
    surface.scrollLeft = drag.left + drag.x - event.clientX;
    surface.scrollTop = drag.top + drag.y - event.clientY;
  });
  surface.addEventListener('lostpointercapture', () => {
    drag = undefined;
    surface.classList.remove('dragging');
  });
}
