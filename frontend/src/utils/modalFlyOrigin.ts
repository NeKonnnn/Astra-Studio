/**
 * Точка «откуда вылетает» модалка: центр кнопки / координаты клика.
 * Слушатель pointerdown+click (capture) ставится один раз из App.
 */

export type ModalFlyOriginPoint = { x: number; y: number };

const ORIGIN_SELECTOR = [
  'button',
  '[role="button"]',
  'a[href]',
  '[data-modal-fly-origin]',
  '.MuiIconButton-root',
  '.MuiButtonBase-root',
  '.MuiListItemButton-root',
  '.MuiMenuItem-root',
  '.MuiFab-root',
  '.MuiChip-root',
].join(', ');

let lastOrigin: ModalFlyOriginPoint | null = null;
let lastOriginEl: Element | null = null;

function pointFromElement(el: Element): ModalFlyOriginPoint | null {
  const r = el.getBoundingClientRect();
  if (r.width <= 0 && r.height <= 0) return null;
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function pointFromEventCoords(e: Event): ModalFlyOriginPoint | null {
  // Duck-typing: в jsdom может не быть PointerEvent.
  const any = e as { clientX?: number; clientY?: number; changedTouches?: TouchList; touches?: TouchList };
  if (Number.isFinite(any.clientX) && Number.isFinite(any.clientY)) {
    return { x: any.clientX as number, y: any.clientY as number };
  }
  const t = any.changedTouches?.[0] || any.touches?.[0];
  if (t) return { x: t.clientX, y: t.clientY };
  return null;
}

/** Явно задать якорь (если открытие не из pointer-события). */
export function setModalFlyOrigin(el: Element | null | undefined): void {
  if (!el) return;
  const point = pointFromElement(el);
  if (!point) return;
  lastOriginEl = el;
  lastOrigin = point;
}

export function setModalFlyOriginPoint(point: ModalFlyOriginPoint | null | undefined): void {
  if (!point) return;
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
  lastOriginEl = null;
  lastOrigin = { x: point.x, y: point.y };
}

export function rememberModalFlyOriginFromEvent(e: Event): void {
  const target = e.target;
  if (!(target instanceof Element)) return;
  // Клики внутри уже открытой модалки не должны сдвигать якорь следующей.
  if (target.closest('.MuiModal-root')) return;

  const el = target.closest(ORIGIN_SELECTOR);
  if (el) {
    const fromEl = pointFromElement(el);
    if (fromEl) {
      lastOriginEl = el;
      lastOrigin = fromEl;
      return;
    }
  }

  // Fallback: координаты курсора/тапа (всё равно «от кнопки», а не из центра).
  const fromCoords = pointFromEventCoords(e);
  if (fromCoords) {
    lastOriginEl = el;
    lastOrigin = fromCoords;
  }
}

/** Актуальная точка якоря; если элемент ещё в DOM — пересчитываем rect. */
export function getModalFlyOriginPoint(): ModalFlyOriginPoint | null {
  if (lastOriginEl?.isConnected) {
    const fresh = pointFromElement(lastOriginEl);
    if (fresh) {
      lastOrigin = fresh;
      return fresh;
    }
  }
  return lastOrigin;
}

export function clearModalFlyOrigin(): void {
  lastOrigin = null;
  lastOriginEl = null;
}

/** Глобальный capture-listener; вернуть cleanup. */
export function installModalFlyOriginListener(): () => void {
  const handler = (e: Event) => rememberModalFlyOriginFromEvent(e);
  // pointerdown — до onClick/setState; click — запасной путь (клавиатура/синтетика).
  document.addEventListener('pointerdown', handler, true);
  document.addEventListener('click', handler, true);
  return () => {
    document.removeEventListener('pointerdown', handler, true);
    document.removeEventListener('click', handler, true);
  };
}
