/**
 * Общее поведение модальных окон (MUI Dialog) в стиле современного Qwen Studio:
 * появление — рост от кнопки-источника к центру, закрытие — сжатие обратно к кнопке.
 * Если якорь неизвестен (хоткей и т.п.) — fallback в левый нижний угол.
 *
 * Геометрия и тайминги применяются в DialogFlyToBottomLeftTransition
 * и через defaultProps темы (App.tsx). Якорь клика — utils/modalFlyOrigin.
 */

import type { ModalFlyOriginPoint } from '../utils/modalFlyOrigin';

/** Полная длительность transform enter/exit (мс). */
export const MODAL_FLY_DURATION_MS = 360;

/** Opacity чуть короче transform — мягче «вылетает». */
export const MODAL_FLY_OPACITY_RATIO = 0.75;

/** Отступ fallback-якоря от левого нижнего края viewport (px). */
export const MODAL_FLY_CORNER_OFFSET_PX = 36;

/**
 * Масштаб у кнопки. Не слишком мелкий — иначе «прыжок из ниоткуда»,
 * а не вылет от кнопки.
 */
export const MODAL_FLY_EXIT_SCALE = 0.08;

/** Enter: мягкий ease-out. */
export const MODAL_FLY_EASE_ENTER = 'cubic-bezier(0.22, 1, 0.36, 1)';

/** Exit: чуть резче ease-in (как «улетает»). */
export const MODAL_FLY_EASE_EXIT = 'cubic-bezier(0.55, 0.055, 0.675, 0.19)';

/** Конечное состояние по центру. */
export const MODAL_FLY_CENTER_TRANSFORM = `scale(1)`;

/** Схлопнутое состояние (origin задаётся отдельно через transformOrigin). */
export const MODAL_FLY_EXIT_TRANSFORM = `scale(${MODAL_FLY_EXIT_SCALE})`;

/** Fallback, если нет кнопки: угол + scale (старое поведение). */
export const MODAL_FLY_CORNER_TRANSFORM = `translate(calc(-50vw + ${MODAL_FLY_CORNER_OFFSET_PX}px), calc(50vh - ${MODAL_FLY_CORNER_OFFSET_PX}px)) scale(${MODAL_FLY_EXIT_SCALE})`;

/** Длительность для paper + backdrop у MUI Dialog. */
export const MODAL_DIALOG_TRANSITION_DURATION = {
  enter: MODAL_FLY_DURATION_MS,
  exit: MODAL_FLY_DURATION_MS,
} as const;

/** Длительность fade для opacity относительно transform. */
export function modalFlyOpacityDurationMs(transformMs: number = MODAL_FLY_DURATION_MS): number {
  return Math.round(transformMs * MODAL_FLY_OPACITY_RATIO);
}

/** CSS transform-origin в точке кнопки (координаты viewport ≈ контейнера Dialog). */
export function buildModalFlyTransformOrigin(origin: ModalFlyOriginPoint): string {
  return `${origin.x}px ${origin.y}px`;
}

export function getModalFlyCornerTransformOrigin(
  viewportHeight: number = typeof window !== 'undefined' ? window.innerHeight : 800,
): string {
  return `${MODAL_FLY_CORNER_OFFSET_PX}px ${Math.max(viewportHeight - MODAL_FLY_CORNER_OFFSET_PX, MODAL_FLY_CORNER_OFFSET_PX)}px`;
}

/**
 * Точный translate+scale: центр измеренного paper → точка кнопки.
 * Нужен, если анимируем не fullscreen-container.
 */
export function buildModalFlyFromTransform(
  paper: HTMLElement,
  origin: ModalFlyOriginPoint,
  scale: number = MODAL_FLY_EXIT_SCALE,
): string {
  const prevTransition = paper.style.transition;
  const prevTransform = paper.style.transform;
  paper.style.transition = 'none';
  paper.style.transform = 'none';
  // eslint-disable-next-line @typescript-eslint/no-unused-expressions
  paper.offsetWidth;
  const r = paper.getBoundingClientRect();
  paper.style.transform = prevTransform;
  paper.style.transition = prevTransition;

  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  return `translate(${origin.x - cx}px, ${origin.y - cy}px) scale(${scale})`;
}

/** Viewport-approx: центр экрана → кнопка. */
export function buildModalFlyFromViewportTransform(
  origin: ModalFlyOriginPoint,
  scale: number = MODAL_FLY_EXIT_SCALE,
): string {
  const cx = typeof window !== 'undefined' ? window.innerWidth / 2 : 0;
  const cy = typeof window !== 'undefined' ? window.innerHeight / 2 : 0;
  return `translate(${origin.x - cx}px, ${origin.y - cy}px) scale(${scale})`;
}
