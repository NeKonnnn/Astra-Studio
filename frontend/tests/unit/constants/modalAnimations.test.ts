import {
  MODAL_DIALOG_TRANSITION_DURATION,
  MODAL_FLY_CENTER_TRANSFORM,
  MODAL_FLY_CORNER_OFFSET_PX,
  MODAL_FLY_CORNER_TRANSFORM,
  MODAL_FLY_DURATION_MS,
  MODAL_FLY_EXIT_SCALE,
  MODAL_FLY_EXIT_TRANSFORM,
  buildModalFlyFromViewportTransform,
  buildModalFlyTransformOrigin,
  getModalFlyCornerTransformOrigin,
  modalFlyOpacityDurationMs,
} from '@/constants/modalAnimations';
import {
  clearModalFlyOrigin,
  getModalFlyOriginPoint,
  rememberModalFlyOriginFromEvent,
  setModalFlyOrigin,
} from '@/utils/modalFlyOrigin';

describe('modalAnimations', () => {
  it('задаёт длительность enter/exit для Dialog', () => {
    expect(MODAL_DIALOG_TRANSITION_DURATION.enter).toBe(MODAL_FLY_DURATION_MS);
    expect(MODAL_DIALOG_TRANSITION_DURATION.exit).toBe(MODAL_FLY_DURATION_MS);
    expect(MODAL_FLY_DURATION_MS).toBeGreaterThan(0);
  });

  it('scale у кнопки и fallback-угол', () => {
    expect(MODAL_FLY_EXIT_TRANSFORM).toBe(`scale(${MODAL_FLY_EXIT_SCALE})`);
    expect(MODAL_FLY_CENTER_TRANSFORM).toBe('scale(1)');
    expect(MODAL_FLY_CORNER_TRANSFORM).toContain(`${MODAL_FLY_CORNER_OFFSET_PX}px`);
    expect(MODAL_FLY_CORNER_TRANSFORM).toContain(`scale(${MODAL_FLY_EXIT_SCALE})`);
  });

  it('transform-origin указывает на координаты кнопки', () => {
    expect(buildModalFlyTransformOrigin({ x: 48, y: 320 })).toBe('48px 320px');
    expect(getModalFlyCornerTransformOrigin(900)).toBe(
      `${MODAL_FLY_CORNER_OFFSET_PX}px ${900 - MODAL_FLY_CORNER_OFFSET_PX}px`,
    );
  });

  it('считает более короткий fade для opacity', () => {
    expect(modalFlyOpacityDurationMs(400)).toBe(300);
    expect(modalFlyOpacityDurationMs()).toBe(Math.round(MODAL_FLY_DURATION_MS * 0.75));
  });

  it('строит translate+scale от точки якоря относительно центра viewport', () => {
    const prevW = window.innerWidth;
    const prevH = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    expect(buildModalFlyFromViewportTransform({ x: 100, y: 700 })).toBe(
      `translate(${100 - 500}px, ${700 - 400}px) scale(${MODAL_FLY_EXIT_SCALE})`,
    );
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: prevW });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: prevH });
  });
});

describe('modalFlyOrigin', () => {
  afterEach(() => clearModalFlyOrigin());

  it('запоминает центр кнопки из pointerdown', () => {
    const btn = document.createElement('button');
    btn.getBoundingClientRect = () =>
      ({
        left: 10,
        top: 20,
        width: 40,
        height: 20,
        right: 50,
        bottom: 40,
        x: 10,
        y: 20,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(btn);
    rememberModalFlyOriginFromEvent({ target: btn } as unknown as Event);
    expect(getModalFlyOriginPoint()).toEqual({ x: 30, y: 30 });
    btn.remove();
  });

  it('берёт clientX/clientY если целиться не в кнопку', () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    const ev = new MouseEvent('click', { clientX: 120, clientY: 240, bubbles: true });
    Object.defineProperty(ev, 'target', { value: div });
    rememberModalFlyOriginFromEvent(ev);
    expect(getModalFlyOriginPoint()).toEqual({ x: 120, y: 240 });
    div.remove();
  });

  it('игнорирует клики внутри уже открытой модалки', () => {
    clearModalFlyOrigin();
    const outside = document.createElement('button');
    outside.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 10,
        height: 10,
        right: 10,
        bottom: 10,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    setModalFlyOrigin(outside);

    const modal = document.createElement('div');
    modal.className = 'MuiModal-root';
    const innerBtn = document.createElement('button');
    innerBtn.getBoundingClientRect = () =>
      ({
        left: 200,
        top: 200,
        width: 20,
        height: 20,
        right: 220,
        bottom: 220,
        x: 200,
        y: 200,
        toJSON: () => ({}),
      }) as DOMRect;
    modal.appendChild(innerBtn);
    document.body.appendChild(modal);
    document.body.appendChild(outside);

    rememberModalFlyOriginFromEvent({ target: innerBtn } as unknown as Event);
    expect(getModalFlyOriginPoint()).toEqual({ x: 5, y: 5 });

    modal.remove();
    outside.remove();
  });
});
